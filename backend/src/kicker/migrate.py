# SPDX-FileCopyrightText: 2026 tbazina
# SPDX-License-Identifier: MIT

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect
from sqlalchemy.engine import Engine


def migration_config() -> Config:
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).with_name("migrations")))
    return config


def upgrade_database(engine: Engine) -> None:
    with engine.begin() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        tables = inspect(connection).get_table_names()
        if tables and "alembic_version" not in tables:
            raise RuntimeError("Configure a fresh KICKER_DATABASE_URL for this application.")
        config = migration_config()
        config.attributes["connection"] = connection
        command.upgrade(config, "head")


if __name__ == "__main__":
    from .db import engine

    upgrade_database(engine)
