# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

"""Start the browser tests with disposable SQLite storage and separate test organizations."""

import os
from tempfile import TemporaryDirectory

import uvicorn


def run(storage: str) -> None:
    os.environ.update(
        KICKER_STORAGE_DIR=storage,
        KICKER_DATABASE_URL=f"sqlite:///{storage}/test.db",
        KICKER_SECRET_KEY="browser-tests-only",
        KICKER_COOKIE_SECURE="false",
        KICKER_PUBLIC_MODE="false",
    )
    from kicker.auth import hash_password
    from kicker.db import SessionLocal, engine
    from kicker.migrate import upgrade_database
    from kicker.models import Organization, User

    upgrade_database(engine)
    password = hash_password("browser-test-password")
    groups = (
        "Office", "Tournament", "Import", "Recovery", "Shared", "North", "South", "Lineup",
        "Visitors", "Targets", "Restore", "Away", "Archive", "Rotation", "Draw recovery", "Quick cup",
    )
    with SessionLocal() as db:
        for i, group in enumerate(groups, start=1):
            db.add(Organization(id=i, name=group))
            db.flush()
            db.add(
                User(
                    name=f"{group} admin",
                    organization_id=i,
                    role="admin",
                    password_hash=password,
                )
            )
            if group != "Import":
                db.add_all(
                    User(
                        name=f"{group} player {n}",
                        organization_id=i,
                        password_hash=password,
                    )
                    for n in range(1, 9)
                )
        db.commit()

    uvicorn.run("kicker.main:app", host="127.0.0.1", port=8000, log_level="warning")
    engine.dispose()


if __name__ == "__main__":
    with TemporaryDirectory(prefix="kicker-browser-") as storage:
        run(storage)
