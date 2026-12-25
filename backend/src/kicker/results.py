from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from . import elo, models, schemas


def roster(
    db: Session, org: int, ids: list[int], *, selectable: bool = False
) -> dict[int, models.User]:
    stmt = select(models.User).where(
        models.User.id.in_(ids),
        models.User.organization_id == org,
        models.User.deleted_at.is_(None),
    )
    if selectable:
        stmt = stmt.where(models.User.deactivation_pending.is_(False))
    users = db.scalars(stmt)
    by_id = {user.id: user for user in users}
    if set(ids) != by_id.keys():
        raise HTTPException(400, "Every player must be an active member of this organization")
    return by_id


def player_display(db: Session, org: int, ids: set[int]) -> dict[int, schemas.PlayerDisplay]:
    if not ids:
        return {}
    rows = db.execute(
        select(models.User.id, models.User.name, models.User.deleted_at).where(
            models.User.organization_id == org, models.User.id.in_(ids)
        )
    )
    return {
        uid: schemas.PlayerDisplay(name=name, inactive=deleted is not None)
        for uid, name, deleted in rows
    }


def ratings(user: models.User) -> elo.PlayerRatings:
    return elo.PlayerRatings(
        user.id, user.rating_attacker, user.rating_defender, user.rating_singles
    )


def lineup(mode: schemas.Mode, players, users: dict[int, models.User]):
    slots = {(p.team, p.position): ratings(users[p.user_id]) for p in players}
    if mode == "singles":
        return elo.SinglesLineup(slots[1, "singles"], slots[2, "singles"])
    return elo.DoublesLineup(
        slots[1, "attacker"],
        slots[1, "defender"],
        slots[2, "attacker"],
        slots[2, "defender"],
    )


def validate_players(mode: schemas.Mode, players) -> None:
    expected = {"singles"} if mode == "singles" else {"attacker", "defender"}
    if (
        len(players) != 2 * len(expected)
        or len({p.user_id for p in players}) != len(players)
        or any({p.position for p in players if p.team == side} != expected for side in (1, 2))
    ):
        raise HTTPException(400, "Choose distinct players for every role on both teams")


def validate_score(goals: int, score1: int, score2: int) -> None:
    if min(score1, score2) < 0 or max(score1, score2) != goals or score1 == score2:
        raise HTTPException(400, f"Exactly one team must finish with {goals} goals")


def apply_ratings(match: models.Match, users: dict[int, models.User]) -> None:
    game = lineup(match.mode, match.players, users)
    if isinstance(game, elo.SinglesLineup):
        deltas = elo.singles_deltas(game, match.team1_score, match.team2_score)
    else:
        deltas = elo.doubles_deltas(game, match.team1_score, match.team2_score)
    for player in match.players:
        user = users[player.user_id]
        position = player.position
        before = getattr(user, f"rating_{position}")
        player.rating_before = before
        player.rating_delta = deltas[user.id, position]
        player.rating_after = before + player.rating_delta
        setattr(user, f"rating_{position}", player.rating_after)
        setattr(user, f"games_{position}", getattr(user, f"games_{position}") + 1)


def record(db: Session, org: int, actor: int | None, payload: schemas.MatchCreateIn, **metadata):
    validate_players(payload.mode, payload.players)
    validate_score(payload.goals_to_win, payload.team1_score, payload.team2_score)
    users = roster(db, org, [p.user_id for p in payload.players])
    match = models.Match(
        organization_id=org,
        created_by_user_id=actor,
        mode=payload.mode,
        goals_to_win=payload.goals_to_win,
        team1_score=payload.team1_score,
        team2_score=payload.team2_score,
        winner_team=1 if payload.team1_score > payload.team2_score else 2,
        players=[models.MatchPlayer(**p.model_dump()) for p in payload.players],
        **metadata,
    )
    apply_ratings(match, users)
    db.add(match)
    db.flush()
    return match


def replay(db: Session, org: int) -> None:
    users = {
        u.id: u for u in db.scalars(select(models.User).where(models.User.organization_id == org))
    }
    for user in users.values():
        for position in ("attacker", "defender", "singles"):
            setattr(user, f"rating_{position}", elo.INITIAL_RATING)
            setattr(user, f"games_{position}", 0)
    for match in db.scalars(
        select(models.Match)
        .options(selectinload(models.Match.players))
        .where(models.Match.organization_id == org, models.Match.voided.is_(False))
        .order_by(models.Match.created_at, models.Match.id)
    ):
        apply_ratings(match, users)
