# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from kicker import db, models
from kicker.auth import hash_password
from kicker.main import create_app


def test_results_roundtrip(admin_client):
    bundle = {
        "version": 1,
        "matches": [
            {
                "mode": "singles",
                "goals_to_win": 5,
                "team1_score": 5,
                "team2_score": 1,
                "created_at": "2026-03-20T11:00:00Z",
                "table_name": "Office",
                "players": [
                    {"name": "A", "position": "singles", "team": 1},
                    {"name": "B", "position": "singles", "team": 2},
                ],
            }
        ],
    }
    invalid = deepcopy(bundle)
    invalid["matches"].append({**bundle["matches"][0], "team2_score": 5})
    response = admin_client.post("/api/results/import", json=invalid)
    assert response.status_code == 400
    assert admin_client.get("/api/matches").json()["total"] == 0
    assert len(admin_client.get("/api/users").json()) == 1
    assert admin_client.post("/api/results/import/preview", json=bundle).json()["count"] == 1
    initial = admin_client.post("/api/results/import", json=bundle)
    assert initial.status_code == 200, initial.text
    assert admin_client.post("/api/results/import", json=bundle).json() == initial.json()
    (match,) = admin_client.get("/api/matches").json()["items"]
    assert match["created_at"] == "2026-03-20T11:00:00Z"
    assert match["table_name"] == "Office"
    assert sorted(p["rating_after"] for p in match["players"]) == [1577.6, 1622.4]
    edition = admin_client.get("/api/results/export").json()
    org = admin_client.post("/api/organizations", json={"name": "Restore"}).json()["id"]
    response = admin_client.post(f"/api/results/import?org_id={org}", json=edition)
    assert (
        response.status_code == 409
    )  # Player names are already registered to the source organization.


@pytest.fixture
def destination(admin_client, monkeypatch, tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'other-host.db'}")
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "SessionLocal", sessionmaker(bind=engine))
    with TestClient(create_app()) as destination:
        with db.SessionLocal() as session:
            session.add(
                models.User(
                    name="Destination",
                    role="admin",
                    password_hash=hash_password("test-password"),
                )
            )
            session.commit()
        assert (
            destination.post(
                "/api/auth/login",
                json={
                    "name": "Destination",
                    "password": "test-password",
                },
            ).status_code
            == 200
        )
        yield destination
    engine.dispose()


def test_export_restores_in_fresh_database(admin_client, destination):
    bundle = {
        "version": 1,
        "matches": [
            {
                "mode": "doubles",
                "goals_to_win": 5,
                "team1_score": 4,
                "team2_score": 5,
                "created_at": "2026-03-20T13:00:00+02:00",
                "table_name": "Table 2",
                "event_name": "Friday",
                "event_key": "first-event",
                "players": [
                    {"name": name, "team": team, "position": pos}
                    for name, team, pos in [
                        ("A", 1, "attacker"),
                        ("B", 1, "defender"),
                        ("C", 2, "attacker"),
                        ("D", 2, "defender"),
                    ]
                ],
            }
        ],
    }
    assert admin_client.post("/api/results/import", json=bundle).status_code == 200
    exported = admin_client.get("/api/results/export").json()
    (source,) = admin_client.get("/api/matches").json()["items"]

    assert destination.post("/api/results/import", json=exported).status_code == 200
    (match,) = destination.get("/api/matches").json()["items"]
    for field in ("created_at", "event_name", "table_name", "team1_score", "team2_score"):
        assert match[field] == source[field]
    assert [p["rating_after"] for p in match["players"]] == [
        p["rating_after"] for p in source["players"]
    ]
    standings = destination.get(f"/api/play/events/{match['event_id']}").json()["standings"]
    assert [row["rank"] for row in standings] == [1, 1, 3, 3]


def _portable_singles(name: str, clock: str = "11:00"):
    return {
        "mode": "singles",
        "goals_to_win": 5,
        "team1_score": 5,
        "team2_score": 1,
        "created_at": f"2026-03-20T{clock}:00Z",
        "players": [
            {"name": name, "team": 1, "position": "singles"},
            {"name": "Opponent", "team": 2, "position": "singles"},
        ],
    }


def test_export_preserves_two_players_with_distinct_unicode_names(admin_client, destination):
    ids = []
    for name in ("Šime", "šime", "Opponent"):
        response = admin_client.post("/api/users", json={"name": name})
        assert response.status_code == 201
        ids.append(response.json()["user"]["id"])

    for player in ids[:2]:
        match = _portable_singles("unused")
        del match["created_at"]
        for slot, uid in zip(match["players"], (player, ids[2]), strict=True):
            del slot["name"]
            slot["user_id"] = uid
        assert admin_client.post("/api/matches", json=match).status_code == 201

    exported = admin_client.get("/api/results/export").json()
    assert exported["version"] == 2
    assert {m["players"][0]["player_key"] for m in exported["matches"]} == {
        str(uid) for uid in ids[:2]
    }
    assert destination.post("/api/results/import", json=exported).status_code == 200
    restored = {u["name"]: u["games_singles"] for u in destination.get("/api/users").json()}
    assert (restored["Šime"], restored["šime"], restored["Opponent"]) == (1, 1, 2)


@pytest.mark.parametrize(
    "problem", ["legacy-alias", "duplicate-name", "inconsistent-key", "missing-key"]
)
def test_import_rejects_ambiguous_identities_without_writes(admin_client, problem):
    games = [_portable_singles("Šime"), _portable_singles("šime")]
    bundle = {"version": 1 if problem == "legacy-alias" else 2, "matches": games}
    if bundle["version"] == 2:
        for i, game in enumerate(games):
            game["players"][0]["player_key"] = str(i)
            game["players"][1]["player_key"] = "opponent"
        match problem:
            case "duplicate-name":
                games[1]["players"][0]["name"] = "ŠIME"
            case "inconsistent-key":
                games[1]["players"][0]["player_key"] = "0"
            case "missing-key":
                del games[1]["players"][0]["player_key"]
    for path in ("/api/results/import/preview", "/api/results/import"):
        response = admin_client.post(path, json=bundle)
        assert response.status_code == 400
        assert "Match 2" in response.json()["detail"]
    assert admin_client.get("/api/matches").json()["total"] == 0
    assert len(admin_client.get("/api/users").json()) == 1


def test_history_filters_compare_instants_in_utc(admin_client):
    bundle = {"version": 1, "matches": [_portable_singles("A"), _portable_singles("A", "12:00")]}
    assert admin_client.post("/api/results/import", json=bundle).status_code == 200
    for after, before in [
        ("2026-03-20T11:00:00Z", "2026-03-20T12:00:00Z"),
        ("2026-03-20T13:00:00+02:00", "2026-03-20T07:00:00-05:00"),
        ("2026-03-20T11:00:00", "2026-03-20T12:00:00"),
    ]:
        response = admin_client.get("/api/matches", params={"after": after, "before": before})
        assert response.status_code == 200
        assert response.json()["total"] == 1
        assert response.json()["items"][0]["created_at"] == "2026-03-20T11:00:00Z"


def test_empty_export_returns_an_actionable_message(admin_client):
    response = admin_client.get("/api/results/export")
    assert response.status_code == 409
    assert response.json() == {"detail": "No results to export"}


def test_table_aliases_match_history_and_performance_before_pagination(admin_client):
    base = _portable_singles("Alias")
    games = [
        {**base, "created_at": f"2026-03-01T12:0{i}:00Z", "table_name": table}
        for i, table in enumerate(["Fábi", "fÁbi", "Other"])
    ]
    imported = admin_client.post("/api/results/import", json={"version": 1, "matches": games})
    assert imported.status_code == 200, imported.text
    for offset, label in enumerate(["fábi", " FÁBI "]):
        history = admin_client.get(
            "/api/matches",
            params={
                "limit": 1,
                "offset": offset,
                "table": label,
            },
        ).json()
        assert history["total"] == 2
        assert history["items"][0]["table_name"] == ["fÁbi", "Fábi"][offset]
    performance = admin_client.get("/api/stats/performance", params={"table": "FÁBI"}).json()
    assert len(performance) == 2 and all(r["games"] == 2 for r in performance)
    assert admin_client.get("/api/stats/performance/options").json()["tables"] == ["Fábi", "Other"]
    assert admin_client.get("/api/matches?table=unknown").json()["total"] == 0
