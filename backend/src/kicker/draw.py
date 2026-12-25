# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from collections import Counter
from itertools import combinations, product
from random import Random

import networkx as nx

from .elo import DoublesLineup, PlayerRatings


def _best_roles(
    first: tuple[int, int],
    second: tuple[int, int],
    ratings: dict[int, PlayerRatings],
    rng: Random,
) -> tuple[DoublesLineup, int]:
    lineups = [
        DoublesLineup(*(ratings[p] for p in (*left, *right)))
        for left, right in product((first, first[::-1]), (second, second[::-1]))
    ]
    rng.shuffle(lineups)
    best = min(lineups, key=lambda g: abs(g.team1_rating - g.team2_rating))
    return best, round(abs(best.team1_rating - best.team2_rating) * 1000)


def lineups(
    selected: list[int],
    ratings: dict[int, PlayerRatings],
    rng: Random,
) -> list[list[dict]]:
    """Draw partners uniformly and minimize the worst opponent gap, then the total gap."""
    player_ids = selected.copy()
    rng.shuffle(player_ids)
    pairs = list(zip(player_ids[::2], player_ids[1::2], strict=True))
    if not pairs:
        return []
    edges = list(combinations(range(len(pairs)), 2))
    rng.shuffle(edges)
    options = {(i, j): _best_roles(pairs[i], pairs[j], ratings, rng) for i, j in edges}

    def opponent_graph(max_gap: int, *, weighted: bool = False) -> nx.Graph:
        graph = nx.Graph()
        graph.add_nodes_from(range(len(pairs)))
        for (i, j), (_, gap) in options.items():
            if gap <= max_gap:
                graph.add_edge(i, j, weight=gap if weighted else 1)
        return graph

    # Find the tightest Elo-gap limit that still allows every pair to play.
    gaps = sorted({gap for _, gap in options.values()})
    low, high = 0, len(gaps) - 1
    while low < high:
        middle = (low + high) // 2
        feasible = nx.max_weight_matching(opponent_graph(gaps[middle]), maxcardinality=True)
        if len(feasible) * 2 == len(pairs):
            high = middle
        else:
            low = middle + 1
    matching = nx.min_weight_matching(opponent_graph(gaps[low], weighted=True))

    games = []
    for edge in sorted(tuple(sorted(edge)) for edge in matching):
        game, _ = options[edge]
        games.append(
            [
                {"user_id": player.user_id, "team": team, "position": position}
                for team, front, back in (
                    (1, game.team1_attacker, game.team1_defender),
                    (2, game.team2_attacker, game.team2_defender),
                )
                for position, player in (("attacker", front), ("defender", back))
            ]
        )
    return games


def table_assignments(games: list[list[dict]], tables: list[str], visits: Counter, rng: Random):
    """Minimize the total number of previous visits across all new table assignments."""
    match_count = len(games)
    edges = list(product(range(match_count), range(len(tables))))
    rng.shuffle(edges)
    graph = nx.Graph()
    for game_index, table_index in edges:
        cost = sum(visits[p["user_id"], tables[table_index]] for p in games[game_index])
        graph.add_edge(game_index, match_count + table_index, weight=cost)
    for game_index, node in sorted(tuple(sorted(edge)) for edge in nx.min_weight_matching(graph)):
        yield tables[node - match_count], games[game_index]
