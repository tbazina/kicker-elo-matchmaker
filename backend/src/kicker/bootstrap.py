"""Create the initial admin user.

Usage: uv run python -m kicker.bootstrap <name>
"""

import getpass
import sys

from .auth import hash_password
from .db import SessionLocal, engine
from .migrate import upgrade_database
from .models import Organization, User


def main(argv: list[str]) -> int:
    if len(argv) != 2 or not (name := argv[1].strip()) or len(name) > 128:
        print("usage: bootstrap <name>", file=sys.stderr)
        return 2
    password = getpass.getpass("Initial admin password: ")
    if len(password) < 12:
        print("Choose a password with at least 12 characters.", file=sys.stderr)
        return 2
    upgrade_database(engine)
    with SessionLocal() as db:
        if db.get(Organization, 1) is None:
            db.add(Organization(id=1, name="Default"))
            db.flush()
        if db.query(User).filter(User.name == name).first():
            print(f"user {name!r} already exists", file=sys.stderr)
            return 1
        db.add(
            User(
                name=name,
                role="admin",
                password_hash=hash_password(password),
                organization_id=1,
            )
        )
        db.commit()
    print(f"created admin {name!r}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
