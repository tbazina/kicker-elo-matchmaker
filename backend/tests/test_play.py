# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from random import Random

import pytest

from kicker import draw, elo, models


def roster(session_factory, count):
    with session_factory() as db:
        players = [models.User(name=f"Player {i + 1}") for i in range(count)]
        db.add_all(players)
        db.flush()
        ids = [p.id for p in players]
        db.commit()
        return ids


def start_event(client, ids, table_count, target):
    response = client.post(
        "/api/play/events",
        json={
            "name": "Friday",
            "player_ids": ids,
            "tables": [f"Table {i + 1}" for i in range(table_count)],
            "goals": 5,
            "target": target,
            "dispatch_mode": "immediate",
            "ranking_rule": "win_rate",
        },
    )
    assert response.status_code == 201, response.text
    event_id = response.json()["id"]
    response = client.post(f"/api/play/events/{event_id}/start")
    assert response.status_code == 200, response.text
    return event_id


def assignments(client):
    return client.get("/api/play").json()["assignments"]


def score(client, game_id, first=5, second=3):
    return client.post(
        f"/api/play/assignments/{game_id}/result",
        json={
            "team1_score": first,
            "team2_score": second,
        },
    )


@pytest.mark.parametrize(("players", "tables"), [(5, 1), (10, 2), (32, 8)])
def test_continuous_tournament(admin_client, session_factory, players, tables):
    ids = roster(session_factory, players)
    event = start_event(admin_client, ids, tables, 3)
    count_by_player = Counter()
    table_visits = Counter()
    for _ in range(players * 3):
        games = assignments(admin_client)
        if not games:
            break
        assert len({g["table_name"] for g in games}) == len(games)
        playing = [p["user_id"] for g in games for p in g["players"]]
        assert len(playing) == len(set(playing))
        game = games[0]
        for player in game["players"]:
            count_by_player[player["user_id"]] += 1
            table_visits[player["user_id"], game["table_name"]] += 1
        response = score(admin_client, game["id"])
        assert response.status_code == 200, response.text
        if tables > 1 and sum(count_by_player.values()) == 4:
            new_games = assignments(admin_client)
            assert any(g["id"] > games[-1]["id"] for g in new_games)
            assert any(g["id"] == games[-1]["id"] for g in new_games)
            if players == 10:
                initially_waiting = set(ids) - set(playing)
                new_game = next(g for g in new_games if g["id"] > games[-1]["id"])
                assert initially_waiting <= {p["user_id"] for p in new_game["players"]}
    assert max(count_by_player.values()) == 3
    assert min(count_by_player.values()) >= 2
    assert not assignments(admin_client)
    details = admin_client.get(f"/api/play/events/{event}").json()
    assert details["state"] == "finished"
    assert sum(row["games"] for row in details["standings"]) == sum(count_by_player.values())
    if tables > 1 and players > tables * 4:
        assert any(
            sum((uid, f"Table {i + 1}") in table_visits for i in range(tables)) > 1 for uid in ids
        )


def test_same_result_is_recorded_once_across_connections(admin_client, session_factory):
    event = start_event(admin_client, roster(session_factory, 8), 2, 1)
    first, second = assignments(admin_client)
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [pool.submit(score, admin_client, game["id"]) for game in (first, first, second)]
        responses = [future.result() for future in futures]
    assert [r.status_code for r in responses] == [200, 200, 200]
    assert responses[0].json()["id"] == responses[1].json()["id"]
    assert admin_client.get("/api/matches").json()["total"] == 2
    assert score(admin_client, first["id"], 0, 5).status_code == 409
    assert admin_client.get(f"/api/play/events/{event}").json()["state"] == "finished"


def test_closing_drains_published_games(admin_client, session_factory):
    event = start_event(admin_client, roster(session_factory, 8), 2, 5)
    games = assignments(admin_client)
    assert admin_client.post(f"/api/play/events/{event}/close").json()["state"] == "closing"
    assert score(admin_client, games[0]["id"]).status_code == 200
    assert assignments(admin_client)[0]["id"] == games[1]["id"]
    assert score(admin_client, games[1]["id"]).status_code == 200
    assert admin_client.get(f"/api/play/events/{event}").json()["state"] == "finished"


@pytest.mark.parametrize(("mode", "size"), [("singles", 2), ("doubles", 4)])
def test_office_queue_refills_and_rotates(admin_client, session_factory, mode, size):
    ids = roster(session_factory, size + 1)
    response = admin_client.put("/api/play/office", json={"enabled": True, "mode": mode})
    assert response.status_code == 200, response.text
    for uid in ids:
        response = admin_client.put(f"/api/play/office/players/{uid}?present=true")
        assert response.status_code == 200, response.text
    (game,) = assignments(admin_client)
    assert {p["user_id"] for p in game["players"]} == set(ids[:size])
    assert score(admin_client, game["id"]).status_code == 200
    (next_game,) = assignments(admin_client)
    assert ids[-1] in {p["user_id"] for p in next_game["players"]}
    admin_client.put("/api/play/office", json={"enabled": False, "mode": mode})
    assert score(admin_client, next_game["id"]).status_code == 200
    assert not assignments(admin_client)


@pytest.mark.parametrize("tournament", [False, True])
def test_board_poll_names_only_active_players_in_its_organization(
    admin_client, session_factory, tournament
):
    ids = roster(session_factory, 5)
    if tournament:
        start_event(admin_client, ids[:4], 1, 1)
    else:
        admin_client.put("/api/play/office", json={"enabled": True, "mode": "doubles"})
        for uid in ids[:4]:
            admin_client.put(f"/api/play/office/players/{uid}?present=true")

    with session_factory() as db:
        db.add(models.Organization(id=2, name="Other organization"))
        db.commit()

    board = admin_client.get("/api/play").json()
    assert board["assignment_player_names"] == {
        str(uid): f"Player {i + 1}" for i, uid in enumerate(ids[:4])
    }
    assert board == admin_client.get("/api/play").json()
    other = admin_client.get("/api/play?org_id=2").json()
    assert other["assignments"] == []
    assert other["assignment_player_names"] == {}
    assert admin_client.get("/api/matches").json()["total"] == 0


def test_draw_uniformity_and_table_rotation():
    ratings = {uid: elo.PlayerRatings(uid, 1600, 1600, 1600) for uid in range(1, 5)}
    partners = Counter()
    for seed in range(600):
        (game,) = draw.lineups(list(ratings), ratings, Random(seed))
        team = next(p["team"] for p in game if p["user_id"] == 1)
        partner = next(p["user_id"] for p in game if p["user_id"] != 1 and p["team"] == team)
        partners[partner] += 1
        assert draw.lineups(list(ratings), ratings, Random(seed)) == [game]
    assert set(partners) == {2, 3, 4}
    assert all(160 < count < 240 for count in partners.values())
    visits = Counter({(uid, "Table 1"): 3 for uid in ratings})
    assert (
        list(draw.table_assignments([game], ["Table 1", "Table 2"], visits, Random(0)))[0][0]
        == "Table 2"
    )


def test_draw_minimizes_worst_opponent_gap_across_tables():
    selected = list(range(8))
    shuffled = selected.copy()
    Random(0).shuffle(shuffled)
    strengths = (1400, 1500, 1501, 1601)
    ratings = {
        uid: elo.PlayerRatings(uid, strength, strength, strength)
        for i, strength in enumerate(strengths)
        for uid in shuffled[2 * i : 2 * i + 2]
    }
    games = draw.lineups(selected, ratings, Random(0))
    gaps = []
    for game in games:
        teams = [[p["user_id"] for p in game if p["team"] == side] for side in (1, 2)]
        for team in teams:
            assert any(set(team) == set(shuffled[i : i + 2]) for i in range(0, 8, 2))
        means = [sum(ratings[uid].attacker for uid in team) / 2 for team in teams]
        gaps.append(abs(means[0] - means[1]))
    assert gaps == [100, 100]


def test_draw_minimizes_table_repeats_across_full_batch():
    games = [[{"user_id": uid} for uid in range(start, start + 4)] for start in (0, 4)]
    visits = Counter({(0, "B"): 1, (4, "B"): 10})
    assignment = list(draw.table_assignments(games, ["A", "B"], visits, Random(0)))
    assert assignment == [("B", games[0]), ("A", games[1])]


@pytest.mark.parametrize("release", ["score", "draw-now"])
def test_regroup_waits_and_protects_shared_table(admin_client, session_factory, release):
    ids = roster(session_factory, 8)
    response = admin_client.post(
        "/api/play/events",
        json={
            "name": "Regroup",
            "player_ids": ids,
            "tables": ["Table 1", "Table 2"],
            "goals": 5,
            "target": 3,
            "dispatch_mode": "regroup",
        },
    )
    assert response.status_code == 201
    event = response.json()["id"]
    assert admin_client.post(f"/api/play/events/{event}/start").status_code == 200
    first, second = sorted(assignments(admin_client), key=lambda game: game["table_name"])
    assert score(admin_client, first["id"]).status_code == 200
    board = admin_client.get("/api/play").json()
    assert board["regroup_hold"]["table_name"] == "Table 1"
    status = admin_client.get("/api/matches/manual-status").json()
    assert status["blocked_by"] == "tournament_hold"
    assert set(status["held_player_ids"]) == {p["user_id"] for p in first["players"]}
    assert len(board["assignments"]) == 1
    assert (
        admin_client.put("/api/play/office", json={"enabled": True, "mode": "singles"}).status_code
        == 200
    )
    for player in first["players"]:
        uid = player["user_id"]
        assert admin_client.put(f"/api/play/office/players/{uid}?present=true").status_code == 200
    assert len(assignments(admin_client)) == 1
    event_url = f"/api/play/events/{event}"
    if release == "score":
        assert score(admin_client, second["id"]).status_code == 200
    else:
        body = {"request_id": "legacy-override"}
        draw_url = f"{event_url}/draw-now"
        response = admin_client.post(draw_url, json=body)
        assert response.status_code == 200
        assert admin_client.get(f"{event_url}/draw-requests/legacy-override").json() == {
            "assignment_ids": response.json()["assignment_ids"],
        }
        assert admin_client.post(draw_url, json=body).json() == response.json()
        assert admin_client.post(draw_url).status_code == 409
    assert len(assignments(admin_client)) == 2
    assert all(game["tournament_id"] == event for game in assignments(admin_client))


def test_regroup_does_not_wait_for_players_reaching_target(admin_client, session_factory):
    ids = roster(session_factory, 8)
    response = admin_client.post(
        "/api/play/events",
        json={
            "name": "Regroup finish",
            "player_ids": ids,
            "tables": ["Table 1", "Table 2"],
            "goals": 5,
            "target": 2,
            "dispatch_mode": "regroup",
        },
    )
    event = response.json()["id"]
    assert admin_client.post(f"/api/play/events/{event}/start").status_code == 200
    first, second = assignments(admin_client)
    assert score(admin_client, first["id"]).status_code == 200
    assert score(admin_client, second["id"]).status_code == 200
    for game in assignments(admin_client):
        assert score(admin_client, game["id"]).status_code == 200
        assert admin_client.get("/api/play").json()["regroup_hold"] is None
    detail = admin_client.get(f"/api/play/events/{event}").json()
    assert detail["state"] == "finished"
    assert all(row["games"] == 2 for row in detail["standings"])


def test_regroup_score_and_override_do_not_double_book(admin_client, session_factory):
    ids = roster(session_factory, 8)
    response = admin_client.post(
        "/api/play/events",
        json={
            "name": "Concurrent regroup",
            "player_ids": ids,
            "tables": ["Table 1", "Table 2"],
            "goals": 5,
            "target": 3,
            "dispatch_mode": "regroup",
        },
    )
    event = response.json()["id"]
    assert admin_client.post(f"/api/play/events/{event}/start").status_code == 200
    first, second = assignments(admin_client)
    assert score(admin_client, first["id"]).status_code == 200
    with ThreadPoolExecutor(max_workers=2) as pool:
        result = pool.submit(score, admin_client, second["id"])
        override = pool.submit(admin_client.post, f"/api/play/events/{event}/draw-now")
        assert result.result().status_code == 200
        assert override.result().status_code in (200, 409)
    games = assignments(admin_client)
    assert len({game["table_name"] for game in games}) == len(games)
    assert len({p["user_id"] for game in games for p in game["players"]}) == len(games) * 4
    assert admin_client.get("/api/matches").json()["total"] == 2


def test_manual_status_tracks_queue_and_reservations(admin_client, session_factory):
    ids = roster(session_factory, 8)
    status_path = "/api/matches/manual-status"
    assert admin_client.get(status_path).json()["blocked_by"] is None
    enabled = admin_client.put("/api/play/office", json={"enabled": True, "mode": "doubles"})
    assert enabled.status_code == 200
    assert admin_client.get(status_path).json()["blocked_by"] == "queue_enabled"
    for uid in ids[:4]:
        assert admin_client.put(f"/api/play/office/players/{uid}?present=true").status_code == 200
    (game,) = assignments(admin_client)
    status = admin_client.get(status_path).json()
    assert status["blocked_by"] == "office_game"
    assert set(status["reserved_player_ids"]) == set(ids[:4])
    assert status["held_player_ids"] == []

    start_event(admin_client, ids[4:], 2, 1)
    paused = admin_client.put("/api/play/office", json={"enabled": False, "mode": "doubles"})
    assert paused.status_code == 200
    manual = {
        "mode": "singles", "goals_to_win": 5, "team1_score": 5, "team2_score": 2,
        "players": [
            {"user_id": uid, "team": i, "position": "singles"}
            for i, uid in enumerate(ids[:2], 1)
        ],
    }
    assert admin_client.post("/api/matches", json=manual).status_code == 409
    assert score(admin_client, game["id"]).status_code == 200
    status = admin_client.get(status_path).json()
    assert status["blocked_by"] is None
    assert set(status["reserved_player_ids"]) == set(ids[4:])
    manual["players"][0]["user_id"] = ids[4]
    assert admin_client.post("/api/matches", json=manual).status_code == 409


def test_finished_standings_keep_inactive_player_names(admin_client, session_factory):
    ids = roster(session_factory, 4)
    event = start_event(admin_client, ids, 1, 1)
    (game,) = assignments(admin_client)
    assert score(admin_client, game["id"]).status_code == 200
    before = admin_client.get(f"/api/play/events/{event}").json()
    assert before["state"] == "finished"
    assert admin_client.delete(f"/api/users/{ids[0]}").status_code == 204
    after = admin_client.get(f"/api/play/events/{event}").json()
    assert before["standings"] == after["standings"]
    assert after["player_display"][str(ids[0])] == {"name": "Player 1", "inactive": True}
    assert after["player_display"][str(ids[1])] == {"name": "Player 2", "inactive": False}
    with session_factory() as db:
        db.add(models.Organization(id=2, name="Second organisation"))
        db.commit()
    assert admin_client.get(f"/api/play/events/{event}?org_id=2").status_code == 404
