# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from collections import Counter
from datetime import UTC, timedelta
from fractions import Fraction
from random import Random
from secrets import randbits

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from . import draw, results, standings, tournament_draw
from . import models as m
from .standings import event_results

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
        published_at=m.utcnow(),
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
        user = db.get(m.User, uid)
        if user.deactivation_pending:
            deactivate(db, user)
        elif entry:
            entry.waiting_since = now
    db.flush()


def deactivate(db: Session, user: m.User) -> None:
    user.deleted_at = m.utcnow()
    user.deactivation_pending = False
    db.execute(delete(m.Session).where(m.Session.user_id == user.id))
    db.execute(delete(m.QueueEntry).where(m.QueueEntry.user_id == user.id))


def _draw_state(db: Session, event: m.Tournament, occupied: list[m.Assignment]):
    underway = [a for a in occupied if a.tournament_id == event.id]
    matches = list(event_results(db, event.id))
    occupied_tables = {tournament_draw.table_key(a.table_name) for a in occupied}
    tables = [t for t in event.tables if tournament_draw.table_key(t) not in occupied_tables]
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
            m.Entrant.removed.is_(False),
            m.User.deleted_at.is_(None),
            m.User.deactivation_pending.is_(False),
        )
        .order_by(m.Entrant.user_id)
    )
    entrants = list(entrants)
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
    return underway, tables, counted, visits, eligible, available, hold, matches, entrants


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
        return _draw_state(db, event, occupied)[6]
    return None


def running_event(db: Session, org: int):
    return db.scalar(
        select(m.Tournament).where(
            m.Tournament.organization_id == org,
            m.Tournament.state == "running",
        )
    )


def office_hold(db: Session, org: int, occupied=None):
    if occupied is None:
        occupied = active_assignments(db, org)
    event = running_event(db, org)
    if event is None or (
        event.dispatch_mode != "regroup"
        and OFFICE_TABLE not in event.tables
        and not event.hold_until
    ):
        return None
    _, tables, _, _, eligible, available, legacy_hold, _, _ = _draw_state(db, event, occupied)
    if legacy_hold:
        return legacy_hold
    if event.draw_version == 2:
        return None
    if OFFICE_TABLE in event.tables and len(eligible) >= 4:
        return {"table_name": OFFICE_TABLE, "player_ids": [e.user_id for e in available]}
    if event.hold_until and tables:
        return {"table_name": tables[0], "player_ids": [e.user_id for e in available]}
    return None


def draw_status(db: Session, event: m.Tournament, occupied=None):
    if occupied is None:
        occupied = active_assignments(db, event.organization_id)
    _, tables, _, _, _, available, hold, _, _ = _draw_state(db, event, occupied)
    waiting = event.hold_until is not None or hold is not None
    return dict(
        free_tables=tables,
        available_players=len(available),
        can_draw=event.state == "running" and bool(tables) and len(available) >= 4,
        waiting=waiting,
        hold_reason="quartet" if hold else event.hold_reason if waiting else None,
        hold_until=event.hold_until.replace(tzinfo=UTC) if event.hold_until else None,
    )


def finish_event(db: Session, event: m.Tournament) -> None:
    event.attendance_field = standings.attendance_field(db, event)
    event.state = "finished"
    event.hold_until = None


def _hold_reason(schedule, state, history, users, seed):
    underway, tables, counted, _, eligible, available, _, _, _ = state
    reasons = {0: "quartet", 1: "partners", 4: "table"}
    if not any(schedule.variety[i] for i in reasons):
        return None

    def repeat_rates(candidate):
        return tuple(Fraction(candidate.variety[i], len(candidate.games)) for i in reasons)

    current = repeat_rates(schedule)
    entries = {e.user_id: e for e in eligible}
    # Check the longest-running tables first and bound work under the writer lock.
    for assignment in underway[:4]:
        released = [entries[p["user_id"]] for p in assignment.players if p["user_id"] in entries]
        future = tournament_draw.schedule(
            available + released,
            tables + [assignment.table_name],
            counted,
            history,
            users,
            seed,
        )
        if future:
            rates = repeat_rates(future)
            if rates < current:
                return next(
                    reason
                    for reason, before, after in zip(
                        reasons.values(),
                        current,
                        rates,
                        strict=True,
                    )
                    if before != after
                )
    return None


def _publish_schedule(db, event, state, *, force, request_id):
    _, tables, counted, _, eligible, available, _, matches, _ = state
    if event.dispatch_mode == "manual" and not force:
        return
    seed = randbits(48)
    users = results.roster(db, event.organization_id, [e.user_id for e in eligible])
    history = tournament_draw.DrawHistory.from_matches(matches)
    schedule = tournament_draw.schedule(available, tables, counted, history, users, seed)
    if schedule is None:
        return
    now = m.utcnow()
    deadline = event.hold_until.replace(tzinfo=UTC) if event.hold_until else None
    if event.dispatch_mode == "balanced" and not force and (deadline is None or now < deadline):
        reason = _hold_reason(schedule, state, history, users, seed)
        if reason:
            event.hold_until = deadline or (now + timedelta(seconds=60))
            event.hold_reason = reason
            return
    event.hold_until = None
    event.hold_reason = None
    selected = {p["user_id"] for _, game in schedule.games for p in game}
    audit = dict(
        version=3,
        seed=seed,
        request_id=request_id,
        selected=sorted(selected),
        tables=tables,
        available=[
            dict(
                user_id=e.user_id,
                games=counted[e.user_id],
                offset=e.scheduling_offset,
                priority=e.draw_priority,
                waiting_since=e.waiting_since.isoformat(),
            )
            for e in available
        ],
        history_ids=[match.id for match in matches],
        visits=[
            [e.user_id, t, history.visits[e.user_id, tournament_draw.table_key(t)]]
            for e in available
            for t in tables
        ],
        partners=[[a, b, count] for (a, b), count in history.partners.items()],
        opponents=[[a, b, count] for (a, b), count in history.opponents.items()],
        streaks=history.streaks,
        last_partner=history.last_partner,
        last_group=history.last_group,
        last_quartet=history.last_quartet,
        ratings={
            e.user_id: [users[e.user_id].rating_attacker, users[e.user_id].rating_defender]
            for e in available
        },
        variety=schedule.variety,
        gaps=schedule.gaps,
        gap_limit=schedule.gap_limit,
        displaced=schedule.displaced,
        plan=schedule.batch,
    )
    for entry in available:
        if entry.user_id in selected:
            entry.draw_priority = False
        else:
            entry.draw_priority = entry.draw_priority or entry.user_id == schedule.displaced
            entry.scheduling_offset = max(0, entry.scheduling_offset - 1)
    for table, game in schedule.games:
        reserve(db, event.organization_id, event.id, table, "doubles", event.goals, game, audit)


def _draw_tournament(
    db: Session,
    event: m.Tournament,
    occupied: list[m.Assignment],
    *,
    force: bool = False,
    request_id: str | None = None,
) -> None:
    if event.state == "closing" and not any(a.tournament_id == event.id for a in occupied):
        finish_event(db, event)
    if event.state != "running":
        return
    state = _draw_state(db, event, occupied)
    underway, tables, counted, visits, eligible, available, hold, _, entrants = state
    if len(eligible) < 4 and not underway and (len(entrants) >= 4 or event.draw_version == 2):
        finish_event(db, event)
        return
    if event.draw_version == 3:
        if not tables or len(available) < 4:
            event.hold_until = None
            return
        _publish_schedule(db, event, state, force=force, request_id=request_id)
        return
    count = min(len(tables), len(available) // 4) * 4
    if not count or (hold and not force):
        return
    seed = randbits(48)
    rng = Random(seed)
    Random(f"entrants:{seed}").shuffle(available)
    available.sort(key=lambda e: (counted[e.user_id] + e.scheduling_offset, e.waiting_since))
    selected = [e.user_id for e in available[:count]]
    users = results.roster(db, event.organization_id, selected)
    ratings = {uid: results.ratings(users[uid]) for uid in selected}
    games = draw.lineups(selected, ratings, rng)
    audit = dict(
        version=2,
        **({"request_id": request_id} if request_id else {}),
        seed=seed,
        selected=selected,
        available=[
            {
                "user_id": e.user_id,
                "games": counted[e.user_id],
                "offset": e.scheduling_offset,
                "waiting_since": e.waiting_since.isoformat(),
            }
            for e in available
        ],
        tables=tables,
        visits=[[uid, t, visits[uid, t]] for uid in selected for t in tables],
        ratings={uid: [r.attacker, r.defender] for uid, r in ratings.items()},
    )
    for entry in available[count:]:
        entry.scheduling_offset = max(0, entry.scheduling_offset - 1)
    for table, game in draw.table_assignments(games, tables, visits, rng):
        reserve(db, event.organization_id, event.id, table, "doubles", event.goals, game, audit)


def fill_tables(
    db: Session, org: int, *, force: bool = False, request_id: str | None = None
) -> None:
    from .routers.settings_router import _get_goals_to_win

    db.flush()
    event = db.scalar(
        select(m.Tournament).where(
            m.Tournament.organization_id == org,
            m.Tournament.state != "finished",
        )
    )
    if event:
        _draw_tournament(db, event, active_assignments(db, org), force=force, request_id=request_id)

    office = db.get(m.OfficeQueue, org)
    if not office or not office.enabled:
        return
    occupied = active_assignments(db, org)
    if any(a.table_name == OFFICE_TABLE for a in occupied):
        return
    busy = {p["user_id"] for a in occupied for p in a.players}
    hold = office_hold(db, org, occupied)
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
            m.User.deactivation_pending.is_(False),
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


def scheduling_offset(db: Session, event: m.Tournament, uid: int) -> int:
    state = _draw_state(db, event, active_assignments(db, event.organization_id))
    counts = state[2]
    peers = sorted(counts[e.user_id] + e.scheduling_offset for e in state[8] if e.user_id != uid)
    return max(0, peers[(len(peers) - 1) // 2] - 1 - counts[uid]) if peers else 0
