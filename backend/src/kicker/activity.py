from collections import Counter
from fractions import Fraction
from random import Random
from secrets import randbits

from sqlalchemy import delete, select
from sqlalchemy.orm import Session, selectinload

from . import draw, results
from . import models as m

OFFICE_TABLE = "Table 1"


def active_assignments(db: Session, org: int) -> list[m.Assignment]:
    return list(
        db.scalars(
            select(m.Assignment)
            .where(
                m.Assignment.organization_id == org,
                m.Assignment.active.is_(True),
            )
            .order_by(m.Assignment.id)
        )
    )


def event_results(db: Session, event: int):
    return db.scalars(
        select(m.Match)
        .options(selectinload(m.Match.players))
        .where(
            m.Match.event_id == event,
            m.Match.voided.is_(False),
        )
    )


def standings(db: Session, event: int):
    games, wins, margin = Counter(), Counter(), Counter()
    for match in event_results(db, event):
        for player in match.players:
            games[player.user_id] += 1
            wins[player.user_id] += player.team == match.winner_team
            difference = match.team1_score - match.team2_score
            margin[player.user_id] += difference if player.team == 1 else -difference

    def score(uid):
        return Fraction(wins[uid], games[uid]), Fraction(margin[uid], games[uid])

    rows = []
    previous = None
    rank = 0
    for uid in sorted(games, key=lambda uid: (*score(uid), -uid), reverse=True):
        if score(uid) != previous:
            rank = len(rows) + 1
        previous = score(uid)
        rows.append(
            dict(
                user_id=uid,
                rank=rank,
                games=games[uid],
                wins=wins[uid],
                goal_difference=margin[uid],
            )
        )
    return rows


def reserve(
    db: Session,
    org: int,
    event: int | None,
    table: str,
    mode: str,
    goals: int,
    players: list[dict],
    audit: dict,
) -> None:
    assignment = m.Assignment(
        organization_id=org,
        tournament_id=event,
        table_name=table,
        mode=mode,
        goals=goals,
        players=players,
        draw=audit,
    )
    db.add(assignment)
    db.flush()
    db.add_all(
        [m.ReservedPlayer(user_id=p["user_id"], assignment_id=assignment.id) for p in players]
    )
    db.flush()


def release(db: Session, assignment: m.Assignment) -> None:
    assignment.active = False
    db.execute(delete(m.ReservedPlayer).where(m.ReservedPlayer.assignment_id == assignment.id))
    now = m.utcnow()
    for player in assignment.players:
        uid = player["user_id"]
        if assignment.tournament_id is not None:
            entry = db.get(m.Entrant, (assignment.tournament_id, uid))
        else:
            entry = db.get(m.QueueEntry, (assignment.organization_id, uid))
        if entry:
            entry.waiting_since = now
    db.flush()


def _draw_state(db: Session, event: m.Tournament, occupied: list[m.Assignment]):
    underway = [a for a in occupied if a.tournament_id == event.id]
    matches = list(event_results(db, event.id))
    tables = [t for t in event.tables if t not in {a.table_name for a in occupied}]
    busy = {p["user_id"] for a in occupied for p in a.players}
    counted, visits = Counter(), Counter()
    for match in matches:
        for p in match.players:
            counted[p.user_id] += 1
            visits[p.user_id, match.table_name] += 1
    for a in underway:
        for p in a.players:
            counted[p["user_id"]] += 1
    entrants = db.scalars(
        select(m.Entrant)
        .join(m.User)
        .where(
            m.Entrant.tournament_id == event.id,
            m.Entrant.withdrawn.is_(False),
            m.User.deleted_at.is_(None),
        )
        .order_by(m.Entrant.user_id)
    )
    eligible = [e for e in entrants if counted[e.user_id] < event.target]
    available = [e for e in eligible if e.user_id not in busy]
    underway_ids = {p["user_id"] for assignment in underway for p in assignment.players}
    hold = None
    idle = {e.user_id for e in available}
    if (
        event.state == "running"
        and event.dispatch_mode == "regroup"
        and len(tables) == 1
        and len(idle) == 4
        and any(e.user_id in underway_ids for e in eligible)
    ):
        previous = max(
            (game for game in matches if game.table_name == tables[0]),
            key=lambda game: game.id,
            default=None,
        )
        if previous and idle == {p.user_id for p in previous.players}:
            hold = {"table_name": tables[0], "player_ids": sorted(idle)}
    return underway, tables, counted, visits, eligible, available, hold


def regroup_hold(db: Session, org: int, occupied: list[m.Assignment] | None = None):
    event = db.scalar(
        select(m.Tournament).where(
            m.Tournament.organization_id == org,
            m.Tournament.state == "running",
            m.Tournament.dispatch_mode == "regroup",
        )
    )
    if event:
        if occupied is None:
            occupied = active_assignments(db, org)
        return _draw_state(db, event, occupied)[-1]
    return None


def _draw_tournament(
    db: Session, event: m.Tournament, occupied: list[m.Assignment], *, force: bool = False
) -> None:
    if event.state == "closing" and not any(a.tournament_id == event.id for a in occupied):
        event.state = "finished"
    if event.state != "running":
        return
    underway, tables, counted, visits, eligible, available, hold = _draw_state(db, event, occupied)
    if len(eligible) < 4 and not underway:
        event.state = "finished"
        return
    count = min(len(tables), len(available) // 4) * 4
    if not count or (hold and not force):
        return
    seed = randbits(48)
    rng = Random(seed)
    Random(f"entrants:{seed}").shuffle(available)
    available.sort(key=lambda e: (counted[e.user_id], e.waiting_since))
    selected = [e.user_id for e in available[:count]]
    users = results.roster(db, event.organization_id, selected)
    ratings = {uid: results.ratings(users[uid]) for uid in selected}
    games = draw.lineups(selected, ratings, rng)
    audit = dict(
        version=2,
        seed=seed,
        selected=selected,
        available=[
            {
                "user_id": e.user_id,
                "games": counted[e.user_id],
                "waiting_since": e.waiting_since.isoformat(),
            }
            for e in available
        ],
        tables=tables,
        visits=[[uid, t, visits[uid, t]] for uid in selected for t in tables],
        ratings={uid: [r.attacker, r.defender] for uid, r in ratings.items()},
    )
    for table, game in draw.table_assignments(games, tables, visits, rng):
        reserve(db, event.organization_id, event.id, table, "doubles", event.goals, game, audit)


def fill_tables(db: Session, org: int, *, force: bool = False) -> None:
    from .routers.settings_router import _get_goals_to_win

    db.flush()
    event = db.scalar(
        select(m.Tournament).where(
            m.Tournament.organization_id == org,
            m.Tournament.state != "finished",
        )
    )
    if event:
        _draw_tournament(db, event, active_assignments(db, org), force=force)

    office = db.get(m.OfficeQueue, org)
    if not office or not office.enabled:
        return
    occupied = active_assignments(db, org)
    if any(a.table_name == OFFICE_TABLE for a in occupied):
        return
    busy = {p["user_id"] for a in occupied for p in a.players}
    hold = regroup_hold(db, org)
    if hold:
        if hold["table_name"] == OFFICE_TABLE:
            return
        busy.update(hold["player_ids"])
    entries = db.scalars(
        select(m.QueueEntry)
        .join(m.User)
        .where(
            m.QueueEntry.organization_id == org,
            m.User.deleted_at.is_(None),
        )
        .order_by(m.QueueEntry.waiting_since, m.QueueEntry.user_id)
    )
    size = 2 if office.mode == "singles" else 4
    selected = [e.user_id for e in entries if e.user_id not in busy][:size]
    if len(selected) != size:
        return
    seed = randbits(48)
    if office.mode == "singles":
        plays = [dict(user_id=uid, team=i, position="singles") for i, uid in enumerate(selected, 1)]
    else:
        users = results.roster(db, org, selected)
        plays = draw.lineups(
            selected, {uid: results.ratings(u) for uid, u in users.items()}, Random(seed)
        )[0]
    reserve(
        db,
        org,
        None,
        OFFICE_TABLE,
        office.mode,
        _get_goals_to_win(db, org),
        plays,
        dict(version=2, selected=selected, seed=seed),
    )
