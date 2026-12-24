import hashlib
from datetime import UTC
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from .. import activity, auth, results, schemas
from .. import models as m
from ..db import begin_write, get_db

router = APIRouter(prefix="/api/results", tags=["results"])
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]


class PortablePlayer(BaseModel):
    name: Name
    team: Literal[1, 2]
    position: schemas.Position


class PortableMatch(BaseModel):
    mode: schemas.Mode
    goals_to_win: int = Field(ge=1, le=99)
    team1_score: int = Field(ge=0, le=99)
    team2_score: int = Field(ge=0, le=99)
    created_at: AwareDatetime
    event_key: str | None = Field(default=None, max_length=80)
    event_name: Name | None = None
    table_name: Name | None = None
    players: list[PortablePlayer] = Field(min_length=2, max_length=4)


class ResultFile(BaseModel):
    version: Literal[1]
    matches: list[PortableMatch] = Field(min_length=1, max_length=100000)


@router.get("/export")
def export(
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    games = db.scalars(
        select(m.Match)
        .options(selectinload(m.Match.players))
        .where(
            m.Match.organization_id == org,
            m.Match.voided.is_(False),
        )
        .order_by(m.Match.created_at, m.Match.id)
    )
    names = {u.id: u.name for u in db.scalars(select(m.User).where(m.User.organization_id == org))}
    return {
        "version": 1,
        "matches": [
            PortableMatch(
                mode=g.mode,
                goals_to_win=g.goals_to_win,
                team1_score=g.team1_score,
                team2_score=g.team2_score,
                created_at=g.created_at.replace(tzinfo=UTC),
                event_key=str(g.event_id) if g.event_id is not None else None,
                event_name=g.event_name,
                table_name=g.table_name,
                players=[
                    PortablePlayer(name=names[p.user_id], team=p.team, position=p.position)
                    for p in sorted(g.players, key=lambda p: (p.team, p.position))
                ],
            ).model_dump(mode="json")
            for g in games
        ],
    }


def validate_file(db: Session, org: int, bundle: ResultFile):
    if (
        db.scalar(select(m.Match.id).where(m.Match.organization_id == org).limit(1))
        or activity.active_assignments(db, org)
        or db.scalar(
            select(m.Tournament.id).where(
                m.Tournament.organization_id == org,
                m.Tournament.state != "finished",
            )
        )
    ):
        raise HTTPException(409, "Import requires an organization with no played or assigned games")
    users: dict[str, list[m.User]] = {}
    for u in db.scalars(select(m.User)):
        users.setdefault(u.name.strip().casefold(), []).append(u)
    mapping = {}
    player_ids = {}
    events = {}
    for i, game in enumerate(bundle.matches, 1):
        try:
            if game.event_key is not None:
                if game.mode != "doubles" or game.event_name is None:
                    raise HTTPException(400, "Tournament games require doubles and an event name")
                metadata = events.setdefault(game.event_key, (game.event_name, game.goals_to_win))
                if metadata != (game.event_name, game.goals_to_win):
                    raise HTTPException(400, "Event metadata conflicts with another match")
            results.validate_score(game.goals_to_win, game.team1_score, game.team2_score)
            players = []
            for player in game.players:
                key = player.name.casefold()
                candidates = users.get(key, [])
                if len(candidates) > 1 or any(
                    u.organization_id != org or u.deleted_at is not None for u in candidates
                ):
                    raise HTTPException(
                        409, f"Player name conflicts with the roster: {player.name}"
                    )
                row = mapping.setdefault(key, dict(name=player.name, user_id=None))
                if candidates:
                    row["name"], row["user_id"] = candidates[0].name, candidates[0].id
                players.append(
                    schemas.MatchPlayerIn(
                        user_id=player_ids.setdefault(key, len(player_ids) + 1),
                        team=player.team,
                        position=player.position,
                    )
                )
            results.validate_players(game.mode, players)
        except HTTPException as error:
            raise HTTPException(error.status_code, f"Match {i}: {error.detail}") from error
    return mapping


@router.post("/import/preview")
def preview(
    bundle: ResultFile,
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    return dict(count=len(bundle.matches), players=list(validate_file(db, org, bundle).values()))


@router.post("/import")
def import_results(
    bundle: ResultFile,
    actor: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    begin_write(db)
    digest = hashlib.sha256(bundle.model_dump_json().encode()).hexdigest()
    receipt = db.get(m.ImportReceipt, org)
    if receipt and receipt.digest == digest:
        return dict(count=receipt.count, receipt=receipt.digest)
    mapping = validate_file(db, org, bundle)
    for row in mapping.values():
        if row["user_id"] is None:
            user = m.User(name=row["name"], organization_id=org)
            db.add(user)
            db.flush()
            row["user_id"] = user.id
    events: dict[str, m.Tournament] = {}
    entrants: set[tuple[int, int]] = set()
    for game in sorted(bundle.matches, key=lambda game: game.created_at):
        players = [
            schemas.MatchPlayerIn(
                user_id=mapping[p.name.casefold()]["user_id"],
                position=p.position,
                team=p.team,
            )
            for p in game.players
        ]
        event_id = None
        if game.event_key is not None:
            event = events.get(game.event_key)
            if event is None:
                event = m.Tournament(
                    organization_id=org,
                    name=game.event_name,
                    tables=[],
                    goals=game.goals_to_win,
                    target=0,
                    state="finished",
                )
                db.add(event)
                db.flush()
                events[game.event_key] = event
            event_id = event.id
            if game.table_name and game.table_name not in event.tables:
                event.tables = [*event.tables, game.table_name]
            for p in players:
                if (event_id, p.user_id) not in entrants:
                    db.add(m.Entrant(tournament_id=event_id, user_id=p.user_id))
                    entrants.add((event_id, p.user_id))
        results.record(
            db,
            org,
            actor.id,
            schemas.MatchCreateIn(
                mode=game.mode,
                goals_to_win=game.goals_to_win,
                team1_score=game.team1_score,
                team2_score=game.team2_score,
                players=players,
            ),
            event_id=event_id,
            event_name=game.event_name,
            table_name=game.table_name,
            created_at=game.created_at.astimezone(UTC),
        )
    db.add(m.ImportReceipt(organization_id=org, digest=digest, count=len(bundle.matches)))
    db.commit()
    return dict(count=len(bundle.matches), receipt=digest)
