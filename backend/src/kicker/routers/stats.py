from collections import Counter, defaultdict
from datetime import datetime
from statistics import mean
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import and_, select
from sqlalchemy.orm import Session, selectinload

from .. import auth, models, results, schemas
from ..db import get_db
from ..tournament_draw import table_key
from .matches import _utc_bound

router = APIRouter(prefix="/api/stats", tags=["stats"])

Mode = Literal["attacker", "defender", "singles"]


def _rating_column(mode: Mode):
    return {
        "attacker": models.User.rating_attacker,
        "defender": models.User.rating_defender,
        "singles": models.User.rating_singles,
    }[mode]


def _games_column(mode: Mode):
    return {
        "attacker": models.User.games_attacker,
        "defender": models.User.games_defender,
        "singles": models.User.games_singles,
    }[mode]


@router.get("/leaderboard")
def leaderboard(
    mode: Mode = Query("attacker"),
    limit: int = Query(100, ge=1, le=500),
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
) -> list[schemas.UserOut]:
    rating = _rating_column(mode)
    games = _games_column(mode)
    rows = (
        db.query(models.User)
        .filter(
            models.User.deleted_at.is_(None),
            models.User.deactivation_pending.is_(False),
            models.User.organization_id == org_id,
            games > 0,
        )
        .order_by(rating.desc(), games.desc(), models.User.name)
        .limit(limit)
        .all()
    )
    return [schemas.UserOut.from_user(u) for u in rows]


@router.get("/users/{user_id}")
def user_stats(
    user_id: int,
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
):
    user = db.get(models.User, user_id)
    if user is None or user.deleted_at is not None or user.organization_id != org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")

    stmt = (
        select(models.MatchPlayer)
        .join(models.Match)
        .where(models.MatchPlayer.user_id == user_id, models.Match.voided.is_(False))
        .options(selectinload(models.MatchPlayer.match).selectinload(models.Match.players))
        .order_by(models.Match.created_at.asc())
    )
    mps: list[models.MatchPlayer] = list(db.scalars(stmt).unique().all())

    history = {"attacker": [], "defender": [], "singles": []}
    wins = Counter()
    losses = Counter()
    partner_games: Counter[int] = Counter()
    opponent_games: Counter[int] = Counter()

    for mp in mps:
        history[mp.position].append(
            {
                "match_id": mp.match_id,
                "created_at": mp.match.created_at.isoformat(),
                "rating_after": mp.rating_after,
                "rating_delta": mp.rating_delta,
            }
        )
        won = mp.match.winner_team == mp.team
        (wins if won else losses)[mp.position] += 1
        for other in mp.match.players:
            if other.user_id == user_id:
                continue
            if other.team == mp.team:
                partner_games[other.user_id] += 1
            else:
                opponent_games[other.user_id] += 1

    def top(c: Counter[int], n: int = 5):
        return [{"user_id": uid, "games": cnt} for uid, cnt in c.most_common(n)]

    return {
        "user": schemas.UserOut.from_user(user),
        "history": history,
        "totals": {
            "attacker": {"wins": wins["attacker"], "losses": losses["attacker"]},
            "defender": {"wins": wins["defender"], "losses": losses["defender"]},
            "singles": {"wins": wins["singles"], "losses": losses["singles"]},
        },
        "top_partners": top(partner_games),
        "top_opponents": top(opponent_games),
    }


@router.get("/global")
def global_stats(
    org_id: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
):
    doubles = (
        db.query(models.Match)
        .filter(
            models.Match.mode == "doubles",
            models.Match.organization_id == org_id,
            models.Match.voided.is_(False),
        )
        .count()
    )
    singles = (
        db.query(models.Match)
        .filter(
            models.Match.mode == "singles",
            models.Match.organization_id == org_id,
            models.Match.voided.is_(False),
        )
        .count()
    )
    active_users = (
        db.query(models.User)
        .filter(
            models.User.deleted_at.is_(None),
            models.User.deactivation_pending.is_(False),
            models.User.organization_id == org_id,
            (models.User.games_attacker + models.User.games_defender + models.User.games_singles)
            > 0,
        )
        .count()
    )
    return {
        "total_matches": doubles + singles,
        "doubles_matches": doubles,
        "singles_matches": singles,
        "active_players": active_users,
    }


def _performance_tables(db: Session, org: int) -> dict[str, str]:
    tables: dict[str, str] = {}
    for table in db.scalars(
        select(models.Match.table_name)
        .where(
            models.Match.organization_id == org,
            models.Match.voided.is_(False),
            models.Match.table_name.is_not(None),
        )
        .distinct()
        .order_by(models.Match.table_name)
    ):
        tables.setdefault(table_key(table), table)
    return tables


@router.get("/performance/options")
def performance_options(
    org: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
):
    events = db.execute(
        select(models.Tournament.id, models.Tournament.name)
        .where(
            models.Tournament.organization_id == org,
            models.Tournament.voided_at.is_(None),
        )
        .order_by(models.Tournament.id.desc())
    )
    return dict(
        events=[dict(id=uid, name=name) for uid, name in events],
        tables=list(_performance_tables(db, org).values()),
    )


@router.get("/performance")
def performance(
    org: int = Depends(auth.get_org_id_public),
    db: Session = Depends(get_db),
    user_id: int | None = None,
    event_id: int | None = None,
    table: str | None = None,
    mode: schemas.Mode | None = None,
    role: schemas.Position | None = None,
    after: datetime | None = None,
    before: datetime | None = None,
):
    filters = [models.Match.organization_id == org, models.Match.voided.is_(False)]
    for column, value in ((models.Match.event_id, event_id), (models.Match.mode, mode)):
        if value is not None:
            filters.append(column == value)
    if after is not None:
        filters.append(models.Match.created_at >= _utc_bound(after))
    if before is not None:
        filters.append(models.Match.created_at < _utc_bound(before))
    if after is not None and before is not None and _utc_bound(after) >= _utc_bound(before):
        raise HTTPException(400, "Before must be later than From")
    player_filters = []
    if user_id is not None:
        player_filters.append(models.MatchPlayer.user_id == user_id)
    if role is not None:
        player_filters.append(models.MatchPlayer.position == role)
    if player_filters:
        filters.append(models.Match.players.any(and_(*player_filters)))
    totals: dict[int, Counter] = defaultdict(Counter)
    splits: dict[int, dict[str, Counter]] = defaultdict(lambda: defaultdict(Counter))
    table_names = _performance_tables(db, org)
    matches = db.scalars(
        select(models.Match)
        .options(selectinload(models.Match.players))
        .where(*filters)
        .execution_options(yield_per=250)
    )
    for match in matches:
        key = table_key(match.table_name)
        if table and key != table_key(table):
            continue
        ratings = {
            team: mean(p.rating_before for p in match.players if p.team == team) for team in (1, 2)
        }
        for player in match.players:
            if (user_id is not None and player.user_id != user_id) or (
                role and player.position != role
            ):
                continue
            goals = (match.team1_score, match.team2_score)
            uid = player.user_id
            for row in (totals[uid], splits[uid][key]):
                row["games"] += 1
                row["wins"] += player.team == match.winner_team
                row["goals_for"] += goals[player.team - 1]
                row["goals_against"] += goals[2 - player.team]
                row["opponent_total"] += ratings[3 - player.team]

    def metrics(row: Counter) -> dict:
        count = row["games"]
        margin = row["goals_for"] - row["goals_against"]
        return dict(
            games=count,
            wins=row["wins"],
            losses=count - row["wins"],
            win_rate=row["wins"] / count,
            goals_for=row["goals_for"],
            goals_against=row["goals_against"],
            goal_difference=margin,
            average_goal_difference=margin / count,
            average_opponent_elo=row["opponent_total"] / count,
        )

    display = results.player_display(db, org, set(totals))
    return [
        dict(
            user_id=uid,
            name=display[uid].name,
            inactive=display[uid].inactive,
            **metrics(row),
            tables=[
                dict(table=table_names.get(key, "Unspecified table"), **metrics(split))
                for key, split in sorted(splits[uid].items())
            ],
        )
        for uid, row in sorted(totals.items(), key=lambda item: (-item[1]["games"], item[0]))
    ]
