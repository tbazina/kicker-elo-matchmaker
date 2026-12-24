from collections import Counter
from itertools import combinations, product
from random import Random

from .elo import DoublesLineup, PlayerRatings


def lineups(
    selected: list[int],
    ratings: dict[int, PlayerRatings],
    rng: Random,
) -> list[list[dict]]:
    """Draw partners uniformly, then choose close opponents and playing roles."""
    player_ids = selected.copy()
    rng.shuffle(player_ids)
    pairs = list(zip(player_ids[::2], player_ids[1::2], strict=True))
    games = []
    while pairs:
        options = [
            (first, second, DoublesLineup(*(ratings[p] for p in (*left, *right))))
            for first, second in combinations(range(len(pairs)), 2)
            for left, right in product(
                (pairs[first], pairs[first][::-1]), (pairs[second], pairs[second][::-1])
            )
        ]
        rng.shuffle(options)
        first, second, game = min(options, key=lambda x: abs(x[2].win_prob_team1() - 0.5))
        pairs.pop(second)
        pairs.pop(first)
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
    available = tables.copy()
    rng.shuffle(available)
    for game in games:
        table = min(available, key=lambda name: sum(visits[p["user_id"], name] for p in game))
        available.remove(table)
        yield table, game
