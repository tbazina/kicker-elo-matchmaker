"""Add optional tournament regrouping."""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade() -> None:
    op.add_column(
        "tournaments",
        sa.Column("dispatch_mode", sa.String(), nullable=False, server_default="immediate"),
    )


def downgrade() -> None:
    op.drop_column("tournaments", "dispatch_mode")
