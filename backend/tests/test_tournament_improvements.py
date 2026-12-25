# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from test_play import assignments, roster, score

from kicker import models
from kicker.main import dispatch_due_holds


def event_path(client, ids, *, tables=("Fabi", "Garlando"), target=12, **kwargs):
    response = client.post(
        "/api/play/events",
        json=dict(
            name="Open doubles",
            player_ids=ids,
            tables=tables,
            goals=5,
            target=target,
            **kwargs,
        ),
    )
    assert response.status_code == 201, response.text
    return f"/api/play/events/{response.json()['id']}"


def act(client, event, action, data=None):
    response = (
        client.post(f"{event}/{action}", json=data) if data else client.post(f"{event}/{action}")
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_manual_batches_mix_ten_players_and_wait_for_operator(
    admin_client,
    session_factory,
    monkeypatch,
):
    monkeypatch.setattr("kicker.activity.randbits", lambda _: 831)
    ids = roster(session_factory, 10)
    event = event_path(admin_client, ids)
    act(admin_client, event, "start")
    assert admin_client.get(event).json()["dispatch_mode"] == "manual"
    assert not assignments(admin_client)
    games_by_player = Counter()
    table_visits = {uid: set() for uid in ids}
    pairings = Counter()
    quartets_by_table = {}
    for round_index in range(5):
        body = {"request_id": f"manual-{round_index}"}
        act(admin_client, event, "draw-now", body)
        games = assignments(admin_client)
        assert len(games) == 2
        assert len({p["user_id"] for game in games for p in game["players"]}) == 8
        for game in games:
            table = game["table_name"]
            lineup = {p["user_id"] for p in game["players"]}
            assert quartets_by_table.get(table) != lineup
            quartets_by_table[table] = lineup
            for team in (1, 2):
                partnership = tuple(
                    sorted(p["user_id"] for p in game["players"] if p["team"] == team)
                )
                pairings[partnership] += 1
            for uid in lineup:
                games_by_player[uid] += 1
                table_visits[uid].add(table)
        assert score(admin_client, games[0]["id"]).status_code == 200
        act(admin_client, event, "draw-now", body)
        assert [g["id"] for g in assignments(admin_client)] == [games[1]["id"]]
        assert score(admin_client, games[1]["id"]).status_code == 200
        assert not assignments(admin_client)

    assert games_by_player == Counter(dict.fromkeys(ids, 4))
    assert all(len(tables) == 2 for tables in table_visits.values())
    assert len(pairings) >= 18


@pytest.mark.parametrize("release", ["deadline", "other_table", "override"])
def test_balanced_holds_and_releases_a_repeat(admin_client, session_factory, release):
    ids = roster(session_factory, 8)
    event = event_path(admin_client, ids, dispatch_mode="balanced")
    act(admin_client, event, "start")
    first, second = assignments(admin_client)
    assert score(admin_client, first["id"]).status_code == 200
    status = admin_client.get(event).json()["draw_status"]
    assert status["waiting"] and status["hold_until"]
    assert [g["id"] for g in assignments(admin_client)] == [second["id"]]

    if release == "deadline":
        with session_factory() as db:
            db.get(models.Tournament, int(event.rsplit("/", 1)[1])).hold_until = (
                models.utcnow() - timedelta(seconds=1)
            )
            db.commit()
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: dispatch_due_holds(), range(2)))
    elif release == "other_table":
        assert score(admin_client, second["id"]).status_code == 200
    else:
        act(admin_client, event, "draw-now", {"request_id": "override"})

    assert len(assignments(admin_client)) == 2
    assert not admin_client.get(event).json()["draw_status"]["waiting"]


def test_late_players_switch_mode_and_defer_deactivation(admin_client, session_factory):
    ids = roster(session_factory, 8)
    event = event_path(admin_client, ids, tables=("Table 1",), dispatch_mode="manual")
    act(admin_client, event, "start")
    for _ in range(4):
        act(admin_client, event, "draw-now")
        assert score(admin_client, assignments(admin_client)[0]["id"]).status_code == 200
    assert admin_client.get("/api/matches/manual-status").json()["blocked_by"] == "tournament_hold"
    added = admin_client.post(f"{event}/entrants", json={"name": "Late player"})
    assert added.status_code == 201, added.text
    uid = added.json()["user_id"]
    assert not assignments(admin_client)
    with session_factory() as db:
        entrant = db.get(models.Entrant, (int(event.rsplit("/", 1)[1]), uid))
        assert not entrant.starter and entrant.scheduling_offset == 1
    assert admin_client.patch(event, json={"dispatch_mode": "immediate"}).status_code == 200
    (game,) = assignments(admin_client)
    player = game["players"][0]["user_id"]
    response = admin_client.delete(f"/api/users/{player}")
    assert response.status_code == 202
    assert player not in {row["id"] for row in admin_client.get("/api/users").json()}
    assert str(player) in admin_client.get("/api/play").json()["assignment_player_names"]
    pending = admin_client.get("/api/users?include_pending=true").json()
    assert next(row for row in pending if row["id"] == player)["deactivation_pending"]
    assert score(admin_client, game["id"]).status_code == 200
    assert player not in {p["user_id"] for g in assignments(admin_client) for p in g["players"]}
    row = admin_client.get(event).json()["player_display"][str(player)]
    assert row["inactive"]


def test_fair_standings_and_history_actions(admin_client, session_factory):
    ids = roster(session_factory, 5)
    empty = event_path(admin_client, ids)
    assert admin_client.delete(empty).status_code == 204
    event = event_path(admin_client, ids[:4], tables=("Fabi",), dispatch_mode="manual")
    act(admin_client, event, "start")
    for _ in range(4):
        act(admin_client, event, "draw-now")
        (game,) = assignments(admin_client)
        assert score(admin_client, game["id"]).status_code == 200
    late = admin_client.post(f"{event}/entrants", json={"user_id": ids[4]})
    assert late.status_code == 201
    act(admin_client, event, "draw-now")
    (game,) = assignments(admin_client)
    assert ids[4] in {p["user_id"] for p in game["players"]}
    assert score(admin_client, game["id"]).status_code == 200
    act(admin_client, event, "close")
    standings = admin_client.get(event).json()["standings"]
    last = standings[-1]
    assert last["user_id"] == ids[4] and last["rank"] is None
    assert last["attendance_minimum"] == 3.5625
    assert last["fair_points"] < last["raw_points"]

    act(admin_client, event, "archive")
    org_ratings = admin_client.get("/api/users").json()
    assert admin_client.get("/api/play").json()["events"] == []
    assert admin_client.get("/api/play?include_archived=true").json()["events"][0]["archived"]
    assert admin_client.get(event).json()["standings"] == standings
    assert admin_client.get("/api/matches").json()["total"] == 5
    export = admin_client.get("/api/results/export").json()
    assert export["version"] == 3
    assert next(iter(export["events"].values()))["ranking_rule"] == "fair_dyp"
    assert admin_client.get("/api/users").json() == org_ratings
    assert admin_client.delete(event).status_code == 409
    act(admin_client, event, "void", {"reason": "Duplicate tournament"})
    act(admin_client, event, "void", {"reason": "Duplicate tournament"})
    assert admin_client.get("/api/matches").json()["total"] == 0
    assert admin_client.get(event).json()["standings"] == []
    with session_factory() as db:
        assert db.query(models.ResultRevision).count() == 5

    with session_factory() as db:
        db.add(models.Organization(id=2, name="Test import"))
        db.commit()
    for match in export["matches"]:
        for player in match["players"]:
            player["name"] += " imported"
    for metadata in export["events"].values():
        for player in metadata["attendance_field"]:
            player["name"] += " imported"
    imported = admin_client.post("/api/results/import?org_id=2", json=export)
    assert imported.status_code == 200, imported.text
    board = admin_client.get("/api/play?org_id=2&include_archived=true").json()
    imported_event = admin_client.get(
        f"/api/play/events/{board['events'][0]['id']}?org_id=2"
    ).json()
    assert imported_event["archived"]
    comparable = ("rank", "games", "wins", "fair_points", "buchholz", "average_goal_difference")
    assert [tuple(row[key] for key in comparable) for row in imported_event["standings"]] == [
        tuple(row[key] for key in comparable) for row in standings
    ]
    assert all(user["rating_attacker"] == 1600 for user in admin_client.get("/api/users").json())


def test_performance_filters_use_actual_pre_match_roles(admin_client, session_factory):
    ids = roster(session_factory, 4)
    event = event_path(admin_client, ids, tables=("Fabi",), target=2)
    act(admin_client, event, "start")
    (first,) = assignments(admin_client)
    assert score(admin_client, first["id"], 5, 1).status_code == 200
    (second,) = assignments(admin_client)
    assert score(admin_client, second["id"], 5, 3).status_code == 200
    uid = first["players"][0]["user_id"]
    url = f"/api/stats/performance?user_id={uid}&table=fabi&mode=doubles"
    response = admin_client.get(url)
    assert response.status_code == 200, response.text
    (row,) = response.json()
    assert row["games"] == 2
    assert row["tables"][0]["table"] == "Fabi"
    assert row["goal_difference"] == row["goals_for"] - row["goals_against"]
    matches = admin_client.get(f"/api/matches?user_id={uid}").json()["items"]
    expected = []
    for match in matches:
        subject = next(p for p in match["players"] if p["user_id"] == uid)
        expected.append(
            sum(p["rating_before"] for p in match["players"] if p["team"] != subject["team"]) / 2
        )
    assert row["average_opponent_elo"] == pytest.approx(sum(expected) / 2)
    assert admin_client.get(url + "&after=2100-01-01T00:00:00Z").json() == []
    assert admin_client.get(f"/api/stats/performance?event_id=999&user_id={uid}").json() == []


def test_draw_replays_from_audit_inputs(admin_client, session_factory):
    from datetime import datetime

    from kicker import tournament_draw
    from kicker.standings import event_results

    event = event_path(admin_client, roster(session_factory, 10), dispatch_mode="manual")
    act(admin_client, event, "start")
    act(admin_client, event, "draw-now")
    for game in assignments(admin_client):
        assert score(admin_client, game["id"]).status_code == 200
    act(admin_client, event, "draw-now")
    published = assignments(admin_client)
    audit = published[0]["draw"]
    with session_factory() as db:
        history = tournament_draw.DrawHistory.from_matches(
            event_results(db, published[0]["tournament_id"])
        )
    available = [
        models.Entrant(
            user_id=row["user_id"],
            scheduling_offset=row["offset"],
            draw_priority=row["priority"],
            waiting_since=datetime.fromisoformat(row["waiting_since"]),
        )
        for row in audit["available"]
    ]
    ratings = {
        int(uid): models.User(
            id=int(uid), rating_attacker=elo[0], rating_defender=elo[1], rating_singles=1600
        )
        for uid, elo in audit["ratings"].items()
    }
    counts = Counter({row["user_id"]: row["games"] for row in audit["available"]})
    replay = tournament_draw.schedule(
        available, audit["tables"], counts, history, ratings, audit["seed"]
    )
    assert sorted(replay.games) == sorted((g["table_name"], g["players"]) for g in published)
    assert max(replay.gaps) <= replay.gap_limit


def test_draw_receipt_survives_concurrent_retry_and_released_games(admin_client, session_factory):
    event = event_path(admin_client, roster(session_factory, 10))
    act(admin_client, event, "start")
    receipt = f"{event}/draw-requests/same-draw"
    assert admin_client.get(receipt).json() == {"assignment_ids": []}
    assert not assignments(admin_client)
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(
            pool.map(
                lambda _: act(admin_client, event, "draw-now", {"request_id": "same-draw"}),
                range(2),
            )
        )
    games = assignments(admin_client)
    ids = [g["id"] for g in games]
    assert len(ids) == 2
    assert [r["assignment_ids"] for r in replies] == [ids, ids]
    assert score(admin_client, ids[0]).status_code == 200
    assert admin_client.post(f"/api/play/assignments/{ids[1]}/cancel").status_code == 200
    assert admin_client.get(receipt).json() == {"assignment_ids": ids}
    assert (
        act(admin_client, event, "draw-now", {"request_id": "same-draw"})["assignment_ids"] == ids
    )
    assert not assignments(admin_client)


def test_one_game_uses_win_rate_and_old_draft_needs_valid_ranking(admin_client, session_factory):
    ids = roster(session_factory, 4)
    settings = dict(name="Short event", player_ids=ids, goals=5, tables=["Fabi"], target=1)
    rejected = admin_client.post("/api/play/events", json={**settings, "ranking_rule": "fair_dyp"})
    assert rejected.status_code == 422
    assert "two games" in rejected.json()["detail"]
    event = event_path(admin_client, ids, tables=("Fabi",), target=1)
    assert admin_client.get(event).json()["ranking_rule"] == "win_rate"
    assert admin_client.patch(event, json={"ranking_rule": "fair_dyp"}).status_code == 422
    with session_factory() as db:
        db.get(models.Tournament, int(event.rsplit("/", 1)[1])).ranking_rule = "fair_dyp"
        db.commit()
    assert admin_client.post(f"{event}/start").status_code == 422
    assert admin_client.get(event).json()["state"] == "draft"
    assert admin_client.patch(event, json={"ranking_rule": "win_rate"}).status_code == 200
    act(admin_client, event, "start")
    (game,) = assignments(admin_client)
    assert score(admin_client, game["id"]).status_code == 200
    detail = admin_client.get(event).json()
    assert detail["state"] == "finished"
    assert [row["rank"] for row in detail["standings"]] == [1, 1, 3, 3]


def test_two_tables_with_uneven_finishes_late_entry_and_pause(
    admin_client,
    session_factory,
    monkeypatch,
):
    monkeypatch.setattr("kicker.activity.randbits", lambda _: 831)
    ids = roster(session_factory, 11)
    event = event_path(admin_client, ids[:10], target=5)
    act(admin_client, event, "start")
    counts = Counter()
    pairs = set()
    visits = {uid: set() for uid in ids}
    last_quartet = {}
    seen = set()
    varied = False

    def inspect_games():
        nonlocal varied
        games = assignments(admin_client)
        used = [p["user_id"] for g in games for p in g["players"]]
        assert len(used) == len(set(used))
        assert len({g["table_name"] for g in games}) == len(games)
        for game in games:
            if game["id"] in seen:
                continue
            seen.add(game["id"])
            table = game["table_name"]
            group = {p["user_id"] for p in game["players"]}
            assert all(counts[player] < 5 for player in group)
            if table in last_quartet:
                varied |= last_quartet[table] != group
            last_quartet[table] = group
            for team in (1, 2):
                pairs.add(tuple(sorted(p["user_id"] for p in game["players"] if p["team"] == team)))
            for player in group:
                visits[player].add(table)
        return games

    def finish(game):
        assert score(admin_client, game["id"], 5, game["id"] % 5).status_code == 200
        counts.update(p["user_id"] for p in game["players"])

    for _ in range(2):
        act(admin_client, event, "draw-now")
        for game in inspect_games():
            finish(game)
    act(admin_client, event, "draw-now")
    first, slow = inspect_games()
    pause = ids[0]
    assert (
        admin_client.patch(f"{event}/entrants/{pause}", json={"status": "paused"}).status_code
        == 200
    )
    assert admin_client.post(f"{event}/entrants", json={"user_id": ids[-1]}).status_code == 201
    finish(first)
    act(admin_client, event, "draw-now")
    fast = next(game for game in inspect_games() if game["id"] != slow["id"])
    assert pause not in {p["user_id"] for p in fast["players"]}
    finish(fast)
    assert (
        admin_client.patch(f"{event}/entrants/{pause}", json={"status": "active"}).status_code
        == 200
    )
    # The second table is still playing across two results on the first table.
    finish(slow)
    for _ in range(12):
        if not admin_client.get(event).json()["draw_status"]["can_draw"]:
            break
        act(admin_client, event, "draw-now")
        for game in inspect_games():
            finish(game)
    assert varied and len(pairs) > 10
    assert sum(len(tables) == 2 for tables in visits.values()) >= 9
    assert 0 < counts[ids[-1]] <= 5
    assert min(counts[uid] for uid in ids[:10]) >= 4
    assert admin_client.get(event).json()["state"] == "finished"
