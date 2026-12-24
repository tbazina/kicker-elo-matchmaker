from copy import deepcopy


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


def test_export_restores_in_fresh_database(admin_client, monkeypatch, tmp_path):
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from kicker import db, models
    from kicker.auth import hash_password
    from kicker.main import create_app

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
        assert destination.post("/api/results/import", json=exported).status_code == 200
        (match,) = destination.get("/api/matches").json()["items"]
        for field in ("created_at", "event_name", "table_name", "team1_score", "team2_score"):
            assert match[field] == source[field]
        assert [p["rating_after"] for p in match["players"]] == [
            p["rating_after"] for p in source["players"]
        ]
        standings = destination.get(f"/api/play/events/{match['event_id']}").json()["standings"]
        assert [row["rank"] for row in standings] == [1, 1, 3, 3]
    engine.dispose()
