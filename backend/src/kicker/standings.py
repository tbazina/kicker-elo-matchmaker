# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from collections import Counter, defaultdict
from fractions import Fraction

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from . import models as m


def event_results(db: Session, event: int):
    return db.scalars(
        select(m.Match)
        .options(selectinload(m.Match.players))
        .where(m.Match.event_id == event, m.Match.voided.is_(False))
        .order_by(m.Match.id)
    )


def attendance_field(db: Session, event: m.Tournament) -> list[int]:
    if event.attendance_field is not None:
        return event.attendance_field
    return list(
        db.scalars(
            select(m.Entrant.user_id)
            .join(m.User)
            .where(
                m.Entrant.tournament_id == event.id,
                m.Entrant.starter.is_(True),
                m.Entrant.withdrawn.is_(False),
                m.Entrant.removed.is_(False),
                m.User.deleted_at.is_(None),
                m.User.deactivation_pending.is_(False),
            )
            .order_by(m.Entrant.user_id)
        )
    )


def standings(db: Session, event: m.Tournament) -> list[dict]:
    games, wins, scored, conceded = Counter(), Counter(), Counter(), Counter()
    opponents = defaultdict(list)
    for match in event_results(db, event.id):
        for player in match.players:
            uid = player.user_id
            games[uid] += 1
            wins[uid] += player.team == match.winner_team
            first = player.team == 1
            scored[uid] += match.team1_score if first else match.team2_score
            conceded[uid] += match.team2_score if first else match.team1_score
            opponents[uid].extend(p.user_id for p in match.players if p.team != player.team)

    field = attendance_field(db, event)
    field_games = sum(games[uid] for uid in field)
    field_average = Fraction(field_games, len(field)) if field else Fraction(0)
    field_rate = (
        Fraction(2 * sum(wins[uid] for uid in field), field_games) if field_games else Fraction(0)
    )
    minimum = field_average * Fraction(3, 4) if field_average >= 4 else Fraction(0)
    raw = {uid: Fraction(2 * wins[uid], count) for uid, count in games.items()}
    avg_margin = {uid: Fraction(scored[uid] - conceded[uid], count) for uid, count in games.items()}
    penalty = {uid: max(0, minimum - count) * field_rate for uid, count in games.items()}
    fair = {uid: raw[uid] - penalty[uid] / games[uid] for uid in games}
    bh = {uid: sum(raw[p] for p in opp) / len(opp) for uid, opp in opponents.items()}
    fair_rule = event.ranking_rule == "fair_dyp"

    def score(uid):
        return (fair[uid], bh[uid], avg_margin[uid]) if fair_rule else (raw[uid], avg_margin[uid])

    rows = []
    previous = None
    rank = 0
    for uid in sorted(
        games, key=lambda uid: (not fair_rule or games[uid] >= 2, *score(uid), -uid), reverse=True
    ):
        provisional = fair_rule and games[uid] < 2
        if not provisional and score(uid) != previous:
            rank = len(rows) + 1
            previous = score(uid)
        rows.append(
            dict(
                user_id=uid,
                rank=None if provisional else rank,
                games=games[uid],
                wins=wins[uid],
                losses=games[uid] - wins[uid],
                win_rate=float(raw[uid] / 2),
                goals_for=scored[uid],
                goals_against=conceded[uid],
                goal_difference=scored[uid] - conceded[uid],
                average_goal_difference=float(avg_margin[uid]),
                raw_points=float(raw[uid]),
                fair_points=float(fair[uid]),
                attendance_minimum=float(minimum),
                points_penalty=float(penalty[uid]),
                buchholz=float(bh[uid]),
                buchholz2=float(sum(bh[p] for p in opponents[uid]) / len(opponents[uid])),
            )
        )
    return rows
