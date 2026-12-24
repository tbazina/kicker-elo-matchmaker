from collections.abc import Generator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings

settings = get_settings()

_connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine = create_engine(settings.database_url, connect_args=_connect_args, future=True)


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_conn, _):
    if not settings.database_url.startswith("sqlite"):
        return
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA journal_mode=WAL")
    cur.execute("PRAGMA foreign_keys=ON")
    cur.execute("PRAGMA busy_timeout=5000")
    cur.execute("PRAGMA synchronous=NORMAL")
    cur.close()


SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def begin_write(db: Session) -> None:
    """Acquire the SQLite writer lock before reading any state the write depends on."""
    from fastapi import HTTPException
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError

    try:
        db.execute(text("BEGIN IMMEDIATE"))
        db.expire_all()
    except OperationalError as error:
        if "locked" not in str(error.orig).lower() and "busy" not in str(error.orig).lower():
            raise
        db.rollback()
        raise HTTPException(
            503, "Table state is busy. Please retry.", headers={"Retry-After": "1"}
        ) from error
