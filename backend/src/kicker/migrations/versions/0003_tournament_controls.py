"""Add versioned tournament rules, scheduling state and archival metadata."""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"

COLUMNS = {
    "users": (
        sa.Column("deactivation_pending", sa.Boolean(), nullable=False, server_default=sa.false()),
    ),
    "tournaments": (
        sa.Column("draw_version", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("ranking_rule", sa.String(), nullable=False, server_default="win_rate"),
        sa.Column("attendance_field", sa.JSON()),
        sa.Column("hold_until", sa.DateTime()),
        sa.Column("hold_reason", sa.String()),
        sa.Column("created_at", sa.DateTime()),
        sa.Column("archived_at", sa.DateTime()),
        sa.Column("voided_at", sa.DateTime()),
        sa.Column("voided_by", sa.Integer(), sa.ForeignKey("users.id")),
        sa.Column("void_reason", sa.String()),
    ),
    "entrants": (
        sa.Column("removed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("starter", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("scheduling_offset", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("draw_priority", sa.Boolean(), nullable=False, server_default=sa.false()),
    ),
    "assignments": (sa.Column("published_at", sa.DateTime()),),
}


def upgrade() -> None:
    for table, columns in COLUMNS.items():
        for column in columns:
            if column.foreign_keys:
                op.add_column(table, column, inline_references=True)
            else:
                op.add_column(table, column)


def downgrade() -> None:
    for table, columns in reversed(list(COLUMNS.items())):
        for column in reversed(columns):
            op.drop_column(table, column.name)
