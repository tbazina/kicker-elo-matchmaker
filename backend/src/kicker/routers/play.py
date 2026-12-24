from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import activity, auth, results, schemas
from .. import models as m
from ..db import begin_write, get_db

router = APIRouter(prefix="/api/play", tags=["play"])


class TournamentIn(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    player_ids: list[int] = Field(min_length=4, max_length=128)
    tables: list[str] = Field(min_length=1, max_length=32)
    goals: int = Field(ge=1, le=99)
    target: int = Field(ge=1, le=99)
    dispatch_mode: Literal["immediate", "regroup"] = "immediate"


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


@router.get("")
def board(org: int = Depends(auth.get_org_id), db: Session = Depends(get_db)):
    events = list(
        db.scalars(
            select(m.Tournament)
            .where(
                m.Tournament.organization_id == org,
            )
            .order_by(m.Tournament.id.desc())
        )
    )
    assignments = activity.active_assignments(db, org)
    player_ids = {player["user_id"] for game in assignments for player in game.players}
    names = dict(
        db.execute(
            select(m.User.id, m.User.name).where(
                m.User.id.in_(player_ids),
                m.User.organization_id == org,
                m.User.deleted_at.is_(None),
            )
        ).tuples().all()
    ) if player_ids else {}
    queue = db.get(m.OfficeQueue, org)
    return {
        "events": [dict(id=e.id, name=e.name, state=e.state) for e in events],
        "assignments": assignments,
        "assignment_player_names": names,
        "office": dict(
            enabled=bool(queue and queue.enabled),
            mode=queue.mode if queue else "doubles",
            table=activity.OFFICE_TABLE,
        ),
        "regroup_hold": activity.regroup_hold(db, org),
        "queue": list(
            db.scalars(
                select(m.QueueEntry.user_id)
                .join(m.User)
                .where(
                    m.QueueEntry.organization_id == org,
                    m.User.deleted_at.is_(None),
                )
                .order_by(m.QueueEntry.waiting_since, m.QueueEntry.user_id)
            )
        ),
    }


@router.get("/events/{event_id}")
def event_detail(event_id: int, org: int = Depends(auth.get_org_id), db: Session = Depends(get_db)):
    event = event_for(db, org, event_id)
    entrants = db.scalars(
        select(m.Entrant)
        .where(m.Entrant.tournament_id == event_id)
        .order_by(m.Entrant.waiting_since, m.Entrant.user_id)
    ).all()
    standings = activity.standings(db, event_id)
    player_ids = {e.user_id for e in entrants} | {row["user_id"] for row in standings}
    return {
        "id": event.id,
        "name": event.name,
        "state": event.state,
        "tables": event.tables,
        "goals": event.goals,
        "target": event.target,
        "dispatch_mode": event.dispatch_mode,
        "regroup_hold": activity.regroup_hold(db, org) if event.state == "running" else None,
        "entrants": [dict(user_id=e.user_id, withdrawn=e.withdrawn) for e in entrants],
        "standings": standings,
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
    results.roster(db, org, payload.player_ids)
    event = m.Tournament(
        organization_id=org,
        name=name,
        tables=tables,
        goals=payload.goals,
        target=payload.target,
        dispatch_mode=payload.dispatch_mode,
    )
    db.add(event)
    db.flush()
    db.add_all([m.Entrant(tournament_id=event.id, user_id=uid) for uid in payload.player_ids])
    db.commit()
    return dict(id=event.id)


@router.post("/events/{event_id}/{action}")
def control_event(
    event_id: int,
    action: Literal["start", "pause", "resume", "close", "draw-now"],
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    event = event_for(db, org, event_id)
    if action == "draw-now":
        if event.state != "running" or not activity.regroup_hold(db, org):
            raise HTTPException(409, "No draw is waiting to regroup")
        activity.fill_tables(db, org, force=True)
        db.commit()
        return dict(state=event.state)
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
    event.state = state
    activity.fill_tables(db, org)
    db.commit()
    return dict(state=event.state)


@router.put("/events/{event_id}/players/{user_id}")
def withdraw(
    event_id: int,
    user_id: int,
    withdrawn: bool,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    event = event_for(db, org, event_id)
    entry = db.get(m.Entrant, (event_id, user_id))
    if entry is None or event.state in ("closing", "finished"):
        raise HTTPException(409, "This entrant cannot be changed")
    results.roster(db, org, [user_id])
    entry.withdrawn = withdrawn
    entry.waiting_since = m.utcnow()
    activity.fill_tables(db, org)
    db.commit()
    return dict(withdrawn=withdrawn)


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
    results.roster(db, org, [user_id])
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
