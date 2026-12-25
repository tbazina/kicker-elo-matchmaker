# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from datetime import UTC
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import activity, auth, results, schemas, standings, tournament_draw
from .. import models as m
from ..db import begin_write, get_db

router = APIRouter(prefix="/api/play", tags=["play"])


Dispatch = Literal["manual", "balanced", "immediate"]
Ranking = Literal["fair_dyp", "win_rate"]


class TournamentIn(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    player_ids: list[int] = Field(min_length=4, max_length=128)
    tables: list[str] = Field(min_length=1, max_length=32)
    goals: int = Field(ge=1, le=99)
    target: int = Field(ge=1, le=99)
    dispatch_mode: Literal["manual", "balanced", "immediate", "regroup"] | None = None
    ranking_rule: Ranking | None = None


class TournamentSettings(BaseModel):
    dispatch_mode: Dispatch | None = None
    ranking_rule: Ranking | None = None


class EventAction(BaseModel):
    request_id: str | None = Field(default=None, min_length=1, max_length=80)
    reason: str | None = Field(default=None, min_length=1, max_length=500)


class EntrantIn(BaseModel):
    user_id: int | None = None
    name: str | None = Field(default=None, min_length=1, max_length=128)


class EntrantStatus(BaseModel):
    status: Literal["active", "paused", "removed"]


class QueueIn(BaseModel):
    enabled: bool
    mode: schemas.Mode


class ScoreIn(BaseModel):
    team1_score: int = Field(ge=0, le=99)
    team2_score: int = Field(ge=0, le=99)
    swap_roles: list[Literal[1, 2]] = Field(default_factory=list)


def event_for(db: Session, org: int, event_id: int) -> m.Tournament:
    event = db.get(m.Tournament, event_id)
    if event is None or event.organization_id != org:
        raise HTTPException(404, "Tournament not found")
    return event


def validate_ranking(ranking: Ranking, target: int) -> None:
    if ranking == "fair_dyp" and target < 2:
        raise HTTPException(
            422, "Fair DYP needs at least two games per player. Use Win Rate for one."
        )


def draw_assignment_ids(db: Session, event_id: int, request_id: str) -> list[int]:
    return list(
        db.scalars(
            select(m.Assignment.id)
            .where(
                m.Assignment.tournament_id == event_id,
                m.Assignment.draw["request_id"].as_string() == request_id,
            )
            .order_by(m.Assignment.id)
        )
    )


@router.get("/events/{event_id}/draw-requests/{request_id}")
def draw_receipt(
    event_id: int,
    request_id: Annotated[str, Path(min_length=1, max_length=80)],
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    event_for(db, org, event_id)
    return dict(assignment_ids=draw_assignment_ids(db, event_id, request_id))


@router.get("")
def board(
    include_archived: bool = False,
    actor: m.User = Depends(auth.get_current_user),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    event_query = select(m.Tournament).where(m.Tournament.organization_id == org)
    if not include_archived:
        event_query = event_query.where(m.Tournament.archived_at.is_(None))
    if not include_archived or actor.role != "admin":
        event_query = event_query.where(m.Tournament.voided_at.is_(None))
    events = list(db.scalars(event_query.order_by(m.Tournament.id.desc())))
    assignments = activity.active_assignments(db, org)
    player_ids = {player["user_id"] for game in assignments for player in game.players}
    names = (
        dict(
            db.execute(
                select(m.User.id, m.User.name).where(
                    m.User.id.in_(player_ids),
                    m.User.organization_id == org,
                    m.User.deleted_at.is_(None),
                )
            )
            .tuples()
            .all()
        )
        if player_ids
        else {}
    )
    queue = db.get(m.OfficeQueue, org)
    return {
        "events": [
            dict(
                id=e.id,
                name=e.name,
                state=e.state,
                created_at=e.created_at.replace(tzinfo=UTC) if e.created_at else None,
                archived=bool(e.archived_at),
                voided=bool(e.voided_at),
            )
            for e in events
        ],
        "assignments": assignments,
        "assignment_player_names": names,
        "office": dict(
            enabled=bool(queue and queue.enabled),
            mode=queue.mode if queue else "doubles",
            table=activity.OFFICE_TABLE,
        ),
        "regroup_hold": activity.office_hold(db, org, assignments),
        "queue": list(
            db.scalars(
                select(m.QueueEntry.user_id)
                .join(m.User)
                .where(
                    m.QueueEntry.organization_id == org,
                    m.User.deleted_at.is_(None),
                    m.User.deactivation_pending.is_(False),
                )
                .order_by(m.QueueEntry.waiting_since, m.QueueEntry.user_id)
            )
        ),
    }


@router.get("/events/{event_id}")
def event_detail(
    event_id: int,
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
    actor: m.User = Depends(auth.get_current_user),
):
    event = event_for(db, org, event_id)
    entrants = db.scalars(
        select(m.Entrant)
        .where(m.Entrant.tournament_id == event_id)
        .order_by(m.Entrant.waiting_since, m.Entrant.user_id)
    ).all()
    if event.voided_at and actor.role != "admin":
        raise HTTPException(404, "Tournament not found")
    rows = standings.standings(db, event)
    player_ids = {e.user_id for e in entrants} | {row["user_id"] for row in rows}
    games = list(standings.event_results(db, event_id))
    activity_history = tournament_draw.DrawHistory.from_matches(games)
    for row in rows:
        uid = row["user_id"]
        row["partners"] = sum(uid in pair for pair in activity_history.partners)
        row["opponents"] = sum(uid in pair for pair in activity_history.opponents)
        row["tables"] = {
            table: activity_history.visits[uid, tournament_draw.table_key(table)]
            for table in event.tables
        }
    has_results = db.scalar(select(m.Match.id).where(m.Match.event_id == event_id).limit(1))
    published = (
        db.scalar(
            select(m.Assignment.id)
            .where(
                m.Assignment.tournament_id == event_id,
            )
            .limit(1)
        )
        is not None
    )
    return {
        "id": event.id,
        "name": event.name,
        "state": event.state,
        "tables": event.tables,
        "goals": event.goals,
        "target": event.target,
        "dispatch_mode": event.dispatch_mode,
        "draw_version": event.draw_version,
        "regroup_hold": activity.regroup_hold(db, org) if event.state == "running" else None,
        "draw_status": activity.draw_status(db, event),
        "ranking_rule": event.ranking_rule,
        "archived": bool(event.archived_at),
        "voided": bool(event.voided_at),
        "void_reason": event.void_reason if actor.role == "admin" else None,
        "can_delete": event.state in ("draft", "finished")
        and not published
        and has_results is None,
        "result_count": len(games),
        "entrants": [
            dict(user_id=e.user_id, withdrawn=e.withdrawn, removed=e.removed) for e in entrants
        ],
        "standings": rows,
        "player_display": results.player_display(db, org, player_ids),
    }


@router.post("/events", status_code=201)
def create_event(
    payload: TournamentIn,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    if db.scalar(
        select(m.Tournament.id).where(
            m.Tournament.organization_id == org,
            m.Tournament.state != "finished",
        )
    ):
        raise HTTPException(409, "Finish the current tournament first")
    ranking = payload.ranking_rule or ("win_rate" if payload.target == 1 else "fair_dyp")
    validate_ranking(ranking, payload.target)
    name = payload.name.strip()
    tables = [t.strip() for t in payload.tables]
    if (
        not name
        or any(not t or len(t) > 80 for t in tables)
        or len({t.casefold() for t in tables}) != len(tables)
        or len(set(payload.player_ids)) != len(payload.player_ids)
    ):
        raise HTTPException(400, "Enter a name, distinct tables and distinct players")
    tables = [
        activity.OFFICE_TABLE if t.casefold() == activity.OFFICE_TABLE.casefold() else t
        for t in tables
    ]
    results.roster(db, org, payload.player_ids, selectable=True)
    event = m.Tournament(
        organization_id=org,
        name=name,
        tables=tables,
        goals=payload.goals,
        target=payload.target,
        dispatch_mode=payload.dispatch_mode or ("manual" if len(tables) > 1 else "immediate"),
        ranking_rule=ranking,
        draw_version=2 if payload.dispatch_mode == "regroup" else 3,
        created_at=m.utcnow(),
    )
    db.add(event)
    db.flush()
    db.add_all([m.Entrant(tournament_id=event.id, user_id=uid) for uid in payload.player_ids])
    db.commit()
    return dict(id=event.id)


@router.post("/events/{event_id}/entrants", status_code=201)
def add_entrant(
    event_id: int,
    payload: EntrantIn,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    event = event_for(db, org, event_id)
    if event.state in ("closing", "finished"):
        raise HTTPException(409, "This tournament has ended")
    if (payload.user_id is None) == (payload.name is None):
        raise HTTPException(400, "Choose a roster player or enter a new name")
    uid = payload.user_id
    if uid is None or db.get(m.Entrant, (event_id, uid)) is None:
        count = db.scalar(select(func.count()).where(m.Entrant.tournament_id == event_id))
        if count >= 128:
            raise HTTPException(409, "The tournament already has 128 entrants")
    if uid is None:
        name = payload.name.strip()
        if not name:
            raise HTTPException(400, "Enter a player name")
        user = m.User(name=name, organization_id=org)
        db.add(user)
        try:
            db.flush()
        except IntegrityError:
            raise HTTPException(
                409, "Name already exists. Choose the player from the roster."
            ) from None
        uid = user.id
    else:
        results.roster(db, org, [uid], selectable=True)
    entry = db.get(m.Entrant, (event_id, uid))
    if entry is None:
        starter = event.state == "draft"
        entry = m.Entrant(
            tournament_id=event_id,
            user_id=uid,
            starter=starter,
            scheduling_offset=0 if starter else activity.scheduling_offset(db, event, uid),
        )
        db.add(entry)
    elif entry.removed:
        entry.removed = False
        entry.withdrawn = False
        entry.waiting_since = m.utcnow()
        entry.scheduling_offset = activity.scheduling_offset(db, event, uid)
    activity.fill_tables(db, org)
    db.commit()
    return dict(user_id=uid)


@router.post("/events/{event_id}/{action}")
def control_event(
    event_id: int,
    action: Literal["start", "pause", "resume", "close", "draw-now", "archive", "restore", "void"],
    payload: EventAction | None = None,
    actor: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    event = event_for(db, org, event_id)
    if action in ("archive", "restore", "void"):
        change_history(db, event, action, actor, payload)
        db.commit()
        return dict(
            state=event.state, archived=bool(event.archived_at), voided=bool(event.voided_at)
        )
    if action == "draw-now":
        request_id = payload.request_id if payload else None
        previous = draw_assignment_ids(db, event_id, request_id) if request_id else []
        if previous:
            return dict(state=event.state, assignment_ids=previous)
        status = activity.draw_status(db, event)
        if not status["can_draw"] or not (event.dispatch_mode == "manual" or status["waiting"]):
            raise HTTPException(
                409, "A draw is not ready. Check free tables and available players."
            )
        activity.fill_tables(db, org, force=True, request_id=request_id)
        assignment_ids = draw_assignment_ids(db, event_id, request_id) if request_id else None
        db.commit()
        return (
            dict(state=event.state, assignment_ids=assignment_ids)
            if request_id
            else dict(
                state=event.state,
            )
        )
    transitions = {
        ("draft", "start"): "running",
        ("running", "pause"): "paused",
        ("paused", "resume"): "running",
        ("draft", "close"): "closing",
        ("paused", "close"): "closing",
        ("running", "close"): "closing",
    }
    state = transitions.get((event.state, action))
    if state is None:
        raise HTTPException(409, "That action is unavailable in the current state")
    if action == "start":
        validate_ranking(event.ranking_rule, event.target)
    event.state = state
    event.hold_until = None
    activity.fill_tables(db, org)
    db.commit()
    return dict(state=event.state)


def change_history(db, event, action, actor, payload):
    if actor.role != "admin":
        raise HTTPException(403, "Admin required")
    if event.state != "finished":
        raise HTTPException(409, "End the tournament and resolve active games first")
    if event.voided_at:
        if action == "void":
            return
        raise HTTPException(409, "This tournament was voided")
    if action == "restore":
        event.archived_at = None
        return
    if action == "void":
        reason = payload.reason.strip() if payload and payload.reason else ""
        if not reason:
            raise HTTPException(400, "Enter a reason for voiding the tournament")
        games = list(standings.event_results(db, event.id))
        if not games:
            raise HTTPException(409, "This tournament has no scores to void")
        for game in games:
            before = schemas.MatchOut.model_validate(game).model_dump(mode="json")
            game.voided = True
            game.version += 1
            db.add(
                m.ResultRevision(
                    match_id=game.id,
                    actor_id=actor.id,
                    reason=reason,
                    before=before,
                    after={**before, "version": game.version, "voided": True},
                )
            )
        event.voided_at = m.utcnow()
        event.voided_by = actor.id
        event.void_reason = reason
        db.flush()
        results.replay(db, event.organization_id)
    event.archived_at = event.archived_at or m.utcnow()


@router.delete("/events/{event_id}", status_code=204)
def delete_event(
    event_id: int,
    _: m.User = Depends(auth.require_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
) -> Response:
    begin_write(db)
    event = event_for(db, org, event_id)
    if (
        event.state not in ("draft", "finished")
        or (
            db.scalar(
                select(m.Assignment.id).where(m.Assignment.tournament_id == event_id).limit(1)
            )
            is not None
        )
        or db.scalar(select(m.Match.id).where(m.Match.event_id == event_id).limit(1)) is not None
    ):
        raise HTTPException(
            409, "Only tournaments without published games or results can be deleted"
        )
    db.execute(delete(m.Entrant).where(m.Entrant.tournament_id == event_id))
    db.delete(event)
    db.commit()
    return Response(status_code=204)


@router.patch("/events/{event_id}")
def update_event(
    event_id: int,
    payload: TournamentSettings,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    event = event_for(db, org, event_id)
    if event.state in ("closing", "finished") or (payload.ranking_rule and event.state != "draft"):
        raise HTTPException(409, "These settings cannot be changed in the current state")
    if payload.ranking_rule:
        validate_ranking(payload.ranking_rule, event.target)
        event.ranking_rule = payload.ranking_rule
    if payload.dispatch_mode and (
        event.dispatch_mode != payload.dispatch_mode or event.draw_version == 2
    ):
        event.dispatch_mode = payload.dispatch_mode
        event.draw_version = 3
        event.hold_until = None
        activity.fill_tables(db, org)
    db.commit()
    return dict(dispatch_mode=event.dispatch_mode, ranking_rule=event.ranking_rule)


@router.patch("/events/{event_id}/entrants/{user_id}")
def entrant_status(
    event_id: int,
    user_id: int,
    payload: EntrantStatus,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    return update_entrant(db, org, event_id, user_id, payload.status)


def update_entrant(db, org, event_id, user_id, status):
    begin_write(db)
    event = event_for(db, org, event_id)
    entry = db.get(m.Entrant, (event_id, user_id))
    if entry is None or event.state in ("closing", "finished"):
        raise HTTPException(409, "This entrant cannot be changed")
    results.roster(db, org, [user_id], selectable=True)
    if status == "active" and entry.withdrawn:
        entry.scheduling_offset = activity.scheduling_offset(db, event, user_id)
    entry.removed = status == "removed"
    entry.withdrawn = status != "active"
    entry.waiting_since = m.utcnow()
    if entry.withdrawn:
        entry.draw_priority = False
    activity.fill_tables(db, org)
    db.commit()
    return dict(withdrawn=entry.withdrawn, removed=entry.removed)


@router.put("/events/{event_id}/players/{user_id}")
def withdraw(
    event_id: int,
    user_id: int,
    withdrawn: bool,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    return update_entrant(db, org, event_id, user_id, "paused" if withdrawn else "active")


@router.put("/office")
def set_office(
    payload: QueueIn,
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    queue = db.get(m.OfficeQueue, org)
    if queue is None:
        queue = m.OfficeQueue(organization_id=org)
        db.add(queue)
    queue.enabled, queue.mode = payload.enabled, payload.mode
    activity.fill_tables(db, org)
    db.commit()
    return payload


@router.put("/office/players/{user_id}")
def check_in(
    user_id: int,
    present: bool,
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    results.roster(db, org, [user_id], selectable=True)
    entry = db.get(m.QueueEntry, (org, user_id))
    if present and entry is None:
        db.add(m.QueueEntry(organization_id=org, user_id=user_id))
    elif not present and entry is not None:
        db.delete(entry)
    activity.fill_tables(db, org)
    db.commit()
    return dict(present=present)


def get_assignment(db: Session, org: int, assignment_id: int) -> m.Assignment:
    assignment = db.get(m.Assignment, assignment_id)
    if assignment is None or assignment.organization_id != org:
        raise HTTPException(404, "Assignment not found")
    return assignment


def require_scorer(actor: m.User, assignment: m.Assignment) -> None:
    if assignment.tournament_id is not None and actor.role not in ("admin", "moderator"):
        raise HTTPException(403, "An organizer must score tournament games")


@router.post("/assignments/{assignment_id}/result")
def submit_score(
    assignment_id: int,
    score: ScoreIn,
    actor: m.User = Depends(auth.get_current_user),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
) -> schemas.MatchOut:
    begin_write(db)
    a = get_assignment(db, org, assignment_id)
    require_scorer(actor, a)
    if a.mode == "singles" and score.swap_roles:
        raise HTTPException(400, "Singles has no doubles roles to swap")
    data = score.model_dump()
    data["swap_roles"] = sorted(set(score.swap_roles))
    match = db.scalar(select(m.Match).where(m.Match.assignment_id == assignment_id))
    if match is not None:
        if match.request_data != data:
            raise HTTPException(409, "A different result was already submitted")
        return schemas.MatchOut.model_validate(match)
    if not a.active:
        raise HTTPException(409, "Assignment was cancelled")
    players = []
    for p in a.players:
        player = schemas.MatchPlayerIn.model_validate(p)
        if player.team in score.swap_roles:
            player.position = "defender" if player.position == "attacker" else "attacker"
        players.append(player)
    event = db.get(m.Tournament, a.tournament_id) if a.tournament_id is not None else None
    match = results.record(
        db,
        org,
        actor.id,
        schemas.MatchCreateIn(
            mode=a.mode,
            goals_to_win=a.goals,
            team1_score=score.team1_score,
            team2_score=score.team2_score,
            players=players,
        ),
        assignment_id=a.id,
        event_id=a.tournament_id,
        event_name=event.name if event else None,
        table_name=a.table_name,
        request_data=data,
    )
    activity.release(db, a)
    activity.fill_tables(db, org)
    db.commit()
    return schemas.MatchOut.model_validate(match)


@router.post("/assignments/{assignment_id}/cancel")
def cancel_assignment(
    assignment_id: int,
    actor: m.User = Depends(auth.get_current_user),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    a = get_assignment(db, org, assignment_id)
    require_scorer(actor, a)
    if a.active:
        activity.release(db, a)
        activity.fill_tables(db, org)
    db.commit()
    return dict(active=False)
