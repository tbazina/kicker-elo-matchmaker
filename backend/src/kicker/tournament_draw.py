# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from collections import Counter
from dataclasses import dataclass
from functools import cache
from itertools import combinations
from math import comb, perm
from random import Random

from . import draw, models, results

TableGame = tuple[str, tuple[int, int, int, int]]


@dataclass
class DrawHistory:
    partners: Counter
    opponents: Counter
    visits: Counter
    last_quartet: dict
    last_partner: dict
    last_group: dict
    streaks: dict

    @classmethod
    def from_matches(cls, matches):
        history = cls(Counter(), Counter(), Counter(), {}, {}, {}, {})
        for match in matches:
            table = table_key(match.table_name)
            teams = [sorted(p.user_id for p in match.players if p.team == side) for side in (1, 2)]
            quartet = tuple(sorted(teams[0] + teams[1]))
            history.last_quartet[table] = quartet
            for team in teams:
                history.partners[tuple(team)] += 1
                history.last_partner[team[0]] = team[1]
                history.last_partner[team[1]] = team[0]
                for uid in team:
                    history.last_group[uid] = quartet
                    history.visits[uid, table] += 1
                    previous, streak = history.streaks.get(uid, (None, 0))
                    history.streaks[uid] = (table, streak + 1 if previous == table else 1)
            for a in teams[0]:
                for b in teams[1]:
                    history.opponents[tuple(sorted((a, b)))] += 1
        return history


def table_key(name: str | None) -> str:
    return name.strip().casefold() if name else ""


def _exact(players, tables):
    if not tables:
        yield ()
        return
    for quartet in combinations(players, 4):
        remaining = tuple(p for p in players if p not in quartet)
        first, *others = quartet
        for second in others:
            pairing = (first, second, *(p for p in others if p != second))
            for rest in _exact(remaining, tables[1:]):
                yield ((tables[0], pairing), *rest)


@dataclass(frozen=True)
class Schedule:
    batch: tuple[TableGame, ...]
    games: list[tuple[str, list[dict]]]
    variety: tuple[int, ...]
    gaps: tuple[int, ...]
    displaced: int | None
    gap_limit: int


def schedule(
    available: list[models.Entrant],
    tables: list[str],
    counted: Counter,
    history: DrawHistory,
    users: dict[int, models.User],
    seed: int,
) -> Schedule | None:
    slots = min(len(tables), len(available) // 4)
    if not slots:
        return None
    rng = Random(seed)
    size = 4 * slots
    entries = {e.user_id: e for e in available}
    counts = {uid: counted[uid] + e.scheduling_offset for uid, e in entries.items()}
    ordered = list(entries)
    rng.shuffle(ordered)
    ordered.sort(
        key=lambda uid: (
            counts[uid],
            not entries[uid].draw_priority,
            entries[uid].waiting_since,
        )
    )
    baseline = ordered[:size]
    boundary = counts[baseline[-1]]
    required = {uid for uid in baseline if counts[uid] < boundary or entries[uid].draw_priority}
    flexible = {uid for uid in ordered[size:] if counts[uid] == boundary + 1}
    pool = tuple(sorted(uid for uid in ordered if counts[uid] <= boundary or uid in flexible))
    ratings = {uid: results.ratings(users[uid]) for uid in pool}

    @cache
    def evaluate(table, pair):
        first, second = pair[:2], pair[2:]
        table = table_key(table)
        lineup, gap = draw._best_roles(first, second, ratings, Random(f"{seed}:{pair}"))
        previous = [history.streaks.get(uid, ("", 0)) for uid in pair]
        quartet = tuple(sorted(pair))
        repeats = sum(history.partners[team] > 0 for team in (first, second))
        cost = (
            int(
                history.last_quartet.get(table) == quartet
                or all(history.last_group.get(uid) == quartet for uid in quartet)
            ),
            repeats,
            sum(history.last_partner.get(team[0]) == team[1] for team in (first, second)),
            sum(history.partners[team] for team in (first, second)),
            sum(t == table and run >= 2 for t, run in previous),
            sum(t == table for t, _ in previous),
            sum(history.visits[uid, table] for uid in pair),
            sum(history.opponents[tuple(sorted((a, b)))] for a in first for b in second),
        )
        return cost, gap, lineup

    def sampled_batches():
        # Include the existing Elo minimax draw as a starting candidate.
        games = draw.lineups(baseline, ratings, rng)
        yield tuple(
            (table, tuple(p["user_id"] for p in game))
            for table, game in draw.table_assignments(
                games,
                tables,
                Counter(
                    {
                        (uid, table): history.visits[uid, table_key(table)]
                        for uid in baseline
                        for table in tables
                    }
                ),
                rng,
            )
        )
        ordinary = sorted(set(pool) - required - flexible)
        for attempt in range(256):
            roster = sorted(required)
            use_flex = bool(flexible and size > len(required) and attempt % 3 == 2)
            roster += rng.sample(ordinary, size - len(roster) - int(use_flex))
            if use_flex:
                roster.append(rng.choice(sorted(flexible)))
            rng.shuffle(roster)
            yield tuple(
                (table, tuple(roster[i * 4 : i * 4 + 4]))
                for i, table in enumerate(rng.sample(tables, slots))
            )

    estimate = perm(len(tables), slots)
    for remaining in range(len(pool), len(pool) - size, -4):
        estimate *= comb(remaining - 1, 3)
    batches = (
        (
            batch
            for chosen_tables in combinations(tables, slots)
            for batch in _exact(pool, chosen_tables)
        )
        if estimate <= 30000
        else sampled_batches()
    )
    candidates = []
    seen = set()
    for batch in batches:
        batch = tuple(
            sorted(
                (
                    table,
                    tuple(
                        p
                        for pair in sorted((tuple(sorted(q[:2])), tuple(sorted(q[2:]))))
                        for p in pair
                    ),
                )
                for table, q in batch
            )
        )
        roster = {uid for _, quartet in batch for uid in quartet}
        added = roster & flexible
        if batch in seen or len(added) > 1 or not required <= roster:
            continue
        seen.add(batch)
        evaluated = [evaluate(table, pair) for table, pair in batch]
        variety = tuple(map(sum, zip(*(item[0] for item in evaluated), strict=True)))
        gaps = tuple(item[1] for item in evaluated)
        omitted = [uid for uid in baseline if uid not in roster]
        displaced = omitted[0] if added else None
        candidates.append((batch, variety, gaps, displaced, evaluated))
    rotation_fields = slice(0, 7)
    ordinary = [candidate for candidate in candidates if candidate[3] is None]
    best_gap = min(max(candidate[2]) for candidate in ordinary)
    baseline_limit = max(150_000, best_gap + 50_000)
    baseline_variety = min(
        candidate[1][rotation_fields]
        for candidate in ordinary
        if max(candidate[2]) <= baseline_limit
    )
    feasible = [
        candidate
        for candidate in candidates
        if candidate[3] is None or candidate[1][rotation_fields] < baseline_variety
    ]
    limit = max(150_000, min(max(candidate[2]) for candidate in feasible) + 50_000)
    acceptable = [candidate for candidate in feasible if max(candidate[2]) <= limit]
    rng.shuffle(acceptable)
    batch, variety, gaps, displaced, evaluated = min(
        acceptable,
        key=lambda candidate: (
            candidate[1],
            max(candidate[2]) // 25_000,
            sum(candidate[2]) // (slots * 25_000),
            candidate[3] is not None,
        ),
    )
    games = []
    for (table, pair), (_, _, lineup) in zip(batch, evaluated, strict=True):
        sides = [
            (lineup.team1_attacker, lineup.team1_defender),
            (lineup.team2_attacker, lineup.team2_defender),
        ]
        Random(f"{seed}:{table}:{pair}:sides").shuffle(sides)
        games.append(
            (
                table,
                [
                    dict(user_id=p.user_id, team=team, position=position)
                    for team, (front, back) in enumerate(sides, 1)
                    for position, p in (("attacker", front), ("defender", back))
                ],
            )
        )
    return Schedule(batch, games, variety, gaps, displaced, limit)
