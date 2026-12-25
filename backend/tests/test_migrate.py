# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from alembic import command
from sqlalchemy import create_engine, text

from kicker.migrate import migration_config, upgrade_database


def test_dispatch_migration_preserves_existing_event(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    try:
        with engine.begin() as connection:
            config = migration_config()
            config.attributes["connection"] = connection
            command.upgrade(config, "0001")
            connection.execute(
                text(
                    "INSERT INTO organizations (id, name, created_at) "
                    "VALUES (1, 'Default', CURRENT_TIMESTAMP)"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO tournaments "
                    "(id, organization_id, name, tables, goals, target, state) "
                    """VALUES (1, 1, 'Existing cup', '["Table 1"]', 5, 3, 'running')"""
                )
            )
        upgrade_database(engine)
        with engine.connect() as connection:
            row = connection.execute(
                text("SELECT name, state, dispatch_mode FROM tournaments")
            ).one()
        assert tuple(row) == ("Existing cup", "running", "immediate")
    finally:
        engine.dispose()
