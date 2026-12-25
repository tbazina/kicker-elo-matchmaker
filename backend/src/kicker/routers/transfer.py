# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

import hashlib
from dataclasses import dataclass
from datetime import UTC
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from .. import activity, auth, results, schemas, standings
from .. import models as m
from ..db import begin_write, get_db

router = APIRouter(prefix="/api/results", tags=["results"])
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
PlayerKey = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
# Match SQLite NOCASE, which folds ASCII letters and preserves other distinct spellings.
SQLITE_NOCASE = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")


class PortablePlayer(BaseModel):
    name: Name
    team: Literal[1, 2]
    position: schemas.Position
    player_key: PlayerKey | None = None

    def identity(self, version: int) -> str:
        if version >= 2:
            if self.player_key is None:
                raise HTTPException(400, "This version requires a player key for every player")
            return self.player_key
        if self.player_key is not None:
            raise HTTPException(400, "Player keys require a version 2 file")
        return self.name.casefold()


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


class EventPlayer(BaseModel):
    player_key: PlayerKey
    name: Name


class EventMetadata(BaseModel):
    ranking_rule: Literal["win_rate", "fair_dyp"]
    attendance_field: list[EventPlayer] = Field(max_length=128)
    archived: bool = False


class ResultFile(BaseModel):
    version: Literal[1, 2, 3]
    matches: list[PortableMatch] = Field(min_length=1, max_length=100000)
    events: dict[str, EventMetadata] | None = None


@dataclass
class ImportPlayer:
    name: str
    user_id: int | None


@router.get("/export")
def export(
    _: m.User = Depends(auth.require_moderator_or_admin),
    org: int = Depends(auth.get_org_id),
    db: Session = Depends(get_db),
):
    games = list(
        db.scalars(
            select(m.Match)
            .options(selectinload(m.Match.players))
            .where(
                m.Match.organization_id == org,
                m.Match.voided.is_(False),
            )
            .order_by(m.Match.created_at, m.Match.id)
        )
    )
    if not games:
        raise HTTPException(409, "No results to export")
    ids = {game.event_id for game in games if game.event_id is not None}
    events = (
        list(
            db.scalars(
                select(m.Tournament).where(
                    m.Tournament.id.in_(ids),
                    m.Tournament.organization_id == org,
                )
            )
        )
        if ids
        else []
    )
    version = (
        3 if any(event.ranking_rule == "fair_dyp" or event.archived_at for event in events) else 2
    )
    names = {u.id: u.name for u in db.scalars(select(m.User).where(m.User.organization_id == org))}
    return {
        "version": version,
        **(
            {
                "events": {
                    str(event.id): EventMetadata(
                        ranking_rule=event.ranking_rule,
                        archived=event.archived_at is not None,
                        attendance_field=[
                            EventPlayer(player_key=str(uid), name=names[uid])
                            for uid in standings.attendance_field(db, event)
                        ],
                    ).model_dump(mode="json")
                    for event in events
                }
            }
            if version == 3
            else {}
        ),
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
                    PortablePlayer(
                        name=names[p.user_id],
                        team=p.team,
                        position=p.position,
                        player_key=str(p.user_id),
                    )
                    for p in sorted(g.players, key=lambda p: (p.team, p.position))
                ],
            ).model_dump(mode="json")
            for g in games
        ],
    }


def validate_file(db: Session, org: int, bundle: ResultFile) -> dict[str, ImportPlayer]:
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
    users = {u.name.translate(SQLITE_NOCASE): u for u in db.scalars(select(m.User))}
    mapping: dict[str, ImportPlayer] = {}
    source_names: dict[str, str] = {}
    name_owners: dict[str, str] = {}
    player_ids: dict[str, int] = {}
    events = {}

    def register_player(key: str, name: str) -> None:
        name_key = name.translate(SQLITE_NOCASE)
        if (
            source_names.setdefault(key, name_key) != name_key
            or name_owners.setdefault(name_key, key) != key
        ):
            raise HTTPException(400, f"Ambiguous player identity: {name}")
        candidate = users.get(name_key)
        if candidate and (
            candidate.organization_id != org
            or candidate.deleted_at
            or candidate.deactivation_pending
        ):
            raise HTTPException(409, f"Player name conflicts with the roster: {name}")
        mapping.setdefault(
            key,
            ImportPlayer(
                candidate.name if candidate else name,
                candidate.id if candidate else None,
            ),
        )

    if bundle.version < 3 and bundle.events is not None:
        raise HTTPException(400, "Tournament metadata requires a version 3 file")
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
                key = player.identity(bundle.version)
                register_player(key, player.name)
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
    if bundle.version == 3:
        if bundle.events is None or set(bundle.events) != set(events):
            raise HTTPException(400, "Tournament metadata must match the events in the results")
        for metadata in bundle.events.values():
            keys = {player.player_key for player in metadata.attendance_field}
            if len(keys) != len(metadata.attendance_field):
                raise HTTPException(400, "Duplicate player in tournament attendance field")
            for player in metadata.attendance_field:
                register_player(player.player_key, player.name)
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
    if bundle.version == 1:
        # Keep the canonical representation used by existing version 1 receipts.
        for game in bundle.matches:
            for player in game.players:
                player.identity(bundle.version)
        receipt_data = bundle.model_dump_json(
            exclude={
                "events": True,
                "matches": {"__all__": {"players": {"__all__": {"player_key"}}}},
            }
        )
    elif bundle.version == 2:
        receipt_data = bundle.model_dump_json(exclude={"events"})
    else:
        receipt_data = bundle.model_dump_json()
    digest = hashlib.sha256(receipt_data.encode()).hexdigest()
    receipt = db.get(m.ImportReceipt, org)
    if receipt and receipt.digest == digest:
        return dict(count=receipt.count, receipt=receipt.digest)
    mapping = validate_file(db, org, bundle)
    for row in mapping.values():
        if row.user_id is None:
            user = m.User(name=row.name, organization_id=org)
            db.add(user)
            db.flush()
            row.user_id = user.id
    events: dict[str, m.Tournament] = {}
    entrants: set[tuple[int, int]] = set()
    for game in sorted(bundle.matches, key=lambda game: game.created_at):
        players = [
            schemas.MatchPlayerIn(
                user_id=mapping[p.identity(bundle.version)].user_id,
                position=p.position,
                team=p.team,
            )
            for p in game.players
        ]
        event_id = None
        if game.event_key is not None:
            event = events.get(game.event_key)
            if event is None:
                metadata = (bundle.events or {}).get(game.event_key)
                event = m.Tournament(
                    organization_id=org,
                    name=game.event_name,
                    tables=[],
                    goals=game.goals_to_win,
                    target=0,
                    state="finished",
                    ranking_rule=metadata.ranking_rule if metadata else "win_rate",
                    archived_at=m.utcnow() if metadata and metadata.archived else None,
                    attendance_field=[
                        mapping[p.player_key].user_id for p in metadata.attendance_field
                    ]
                    if metadata
                    else None,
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
