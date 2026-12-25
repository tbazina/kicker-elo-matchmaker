from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from .. import activity, auth, results, schemas
from .. import models as m
from ..db import begin_write, get_db
from ..tournament_draw import table_key

router = APIRouter(prefix="/api/matches", tags=["matches"])


@router.post("", status_code=201)
def create_match(
    payload: schemas.MatchCreateIn,
    actor: m.User | None = Depends(auth.public_or_user),
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
) -> schemas.MatchOut:
    begin_write(db)
    data = payload.model_dump(exclude={"request_id"})
    if payload.request_id:
        old = db.scalar(
            select(m.Match).where(
                m.Match.organization_id == org_id,
                m.Match.request_id == payload.request_id,
            )
        )
        if old is not None:
            if old.request_data != data:
                raise HTTPException(409, "This submission key already has a different result")
            return schemas.MatchOut.model_validate(old)
    status = manual_status(db, org_id)
    player_ids = {p.user_id for p in payload.players}
    if status.blocked_by and status.blocked_by != "queue_enabled":
        raise HTTPException(409, MANUAL_BLOCK_MESSAGES[status.blocked_by])
    if player_ids.intersection(status.held_player_ids):
        raise HTTPException(409, "The tournament is holding these players for its next draw")
    if status.blocked_by == "queue_enabled":
        raise HTTPException(409, MANUAL_BLOCK_MESSAGES[status.blocked_by])
    if player_ids.intersection(status.reserved_player_ids):
        raise HTTPException(409, "A player already has an assigned game")
    match = results.record(
        db,
        org_id,
        actor.id if actor else None,
        payload,
        table_name=activity.OFFICE_TABLE,
        request_id=payload.request_id,
        request_data=data,
    )
    db.commit()
    return schemas.MatchOut.model_validate(match)


class ManualStatus(BaseModel):
    blocked_by: Literal["office_game", "tournament_game", "tournament_hold", "queue_enabled"] | None
    reserved_player_ids: set[int]
    held_player_ids: set[int]


MANUAL_BLOCK_MESSAGES = {
    "office_game": "Finish the assigned game on the office table first",
    "tournament_game": "The office table is reserved for a tournament game",
    "tournament_hold": "The tournament is holding the office table for its next draw",
    "queue_enabled": "Pause the office queue before saving a manual game",
}


def manual_status(db: Session, org: int) -> ManualStatus:
    assignments = activity.active_assignments(db, org)
    office_game = next(
        (game for game in assignments if game.table_name == activity.OFFICE_TABLE), None
    )
    hold = activity.office_hold(db, org, assignments)
    queue = db.get(m.OfficeQueue, org)
    blocked_by = None
    if office_game is not None:
        blocked_by = "office_game" if office_game.tournament_id is None else "tournament_game"
    elif hold and hold["table_name"] == activity.OFFICE_TABLE:
        blocked_by = "tournament_hold"
    elif queue and queue.enabled:
        blocked_by = "queue_enabled"
    return ManualStatus(
        blocked_by=blocked_by,
        reserved_player_ids={
            p["user_id"] for assignment in assignments for p in assignment.players
        },
        held_player_ids=set(hold["player_ids"]) if hold else set(),
    )


@router.get("/manual-status")
def get_manual_status(
    org: int = Depends(auth.get_org_id_public), db: Session = Depends(get_db)
) -> ManualStatus:
    return manual_status(db, org)


def _utc_bound(value: datetime) -> datetime:
    # Database timestamps are naive UTC. Preserve that interpretation for naive inputs.
    return value.astimezone(UTC).replace(tzinfo=None) if value.tzinfo is not None else value


def table_labels(db: Session, org: int) -> dict[str, list[str]]:
    labels: dict[str, list[str]] = {}
    for label in db.scalars(
        select(m.Match.table_name)
        .where(
            m.Match.organization_id == org,
            m.Match.voided.is_(False),
            m.Match.table_name.is_not(None),
        )
        .distinct()
        .order_by(m.Match.table_name)
    ):
        if key := table_key(label):
            labels.setdefault(key, []).append(label)
    return labels


@router.get("")
def list_matches(
    actor: m.User | None = Depends(auth.public_or_user),
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
    limit: int = Query(50, ge=1),
    offset: int = Query(0, ge=0),
    mode: schemas.Mode | None = None,
    user_id: int | None = None,
    event_id: int | None = None,
    table: str | None = None,
    after: datetime | None = None,
    before: datetime | None = None,
) -> schemas.MatchListOut:
    if limit > 500 and (actor is None or actor.role not in ("admin", "moderator")):
        raise HTTPException(403, "limit must be <= 500 for non-admins")
    filters = [m.Match.organization_id == org_id, m.Match.voided.is_(False)]
    for column, value in (
        (m.Match.mode, mode),
        (m.Match.event_id, event_id),
    ):
        if value is not None:
            filters.append(column == value)
    if key := table_key(table):
        filters.append(m.Match.table_name.in_(table_labels(db, org_id).get(key, [])))
    if user_id is not None:
        filters.append(m.Match.players.any(m.MatchPlayer.user_id == user_id))
    if after is not None:
        filters.append(m.Match.created_at >= _utc_bound(after))
    if before is not None:
        filters.append(m.Match.created_at < _utc_bound(before))
    total = db.scalar(select(func.count()).select_from(m.Match).where(*filters)) or 0
    matches = db.scalars(
        select(m.Match)
        .options(selectinload(m.Match.players))
        .where(*filters)
        .order_by(m.Match.created_at.desc(), m.Match.id.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    player_ids = {p.user_id for match in matches for p in match.players}
    return schemas.MatchListOut(
        items=[schemas.MatchOut.model_validate(match) for match in matches],
        total=total,
        player_display=results.player_display(db, org_id, player_ids),
    )


def find_match(db: Session, org: int, match_id: int) -> m.Match:
    match = db.get(m.Match, match_id)
    if match is None or match.organization_id != org:
        raise HTTPException(404, "Match not found")
    return match


@router.get("/{match_id}")
def get_match(
    match_id: int,
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
) -> schemas.MatchOut:
    match = find_match(db, org_id, match_id)
    if match.voided:
        raise HTTPException(404, "Match was voided")
    return schemas.MatchOut.model_validate(match)


class CorrectionIn(BaseModel):
    version: int = Field(ge=1)
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    team1_score: int | None = Field(default=None, ge=0)
    team2_score: int | None = Field(default=None, ge=0)
    void: bool = False


@router.post("/{match_id}/corrections")
def correct(
    match_id: int,
    payload: CorrectionIn,
    actor: m.User = Depends(auth.require_moderator_or_admin),
    org_id: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
) -> schemas.MatchOut:
    begin_write(db)
    match = find_match(db, org_id, match_id)
    if match.voided or match.version != payload.version:
        raise HTTPException(409, "The result changed. Reload before correcting it.")
    before = schemas.MatchOut.model_validate(match).model_dump(mode="json")
    if payload.void:
        match.voided = True
    else:
        a, b = payload.team1_score, payload.team2_score
        if a is None or b is None:
            raise HTTPException(400, "Enter both final scores")
        results.validate_score(match.goals_to_win, a, b)
        match.team1_score, match.team2_score = a, b
        match.winner_team = 1 if a > b else 2
    match.version += 1
    db.flush()
    results.replay(db, org_id)
    after = schemas.MatchOut.model_validate(match)
    db.add(
        m.ResultRevision(
            match_id=match.id,
            actor_id=actor.id,
            reason=payload.reason,
            before=before,
            after={**after.model_dump(mode="json"), "voided": match.voided},
        )
    )
    activity.fill_tables(db, org_id)
    db.commit()
    return after


@router.get("/{match_id}/corrections")
def correction_log(
    match_id: int,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org_id: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    find_match(db, org_id, match_id)
    return list(
        db.scalars(
            select(m.ResultRevision)
            .where(m.ResultRevision.match_id == match_id)
            .order_by(m.ResultRevision.id)
        )
    )
