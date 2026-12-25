from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    pass


class Organization(Base):
    __tablename__ = "organizations"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(128), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(128, collation="NOCASE"), unique=True, index=True)
    avatar_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    role: Mapped[str] = mapped_column(String(16), default="user")
    password_hash: Mapped[str | None] = mapped_column(String(256), nullable=True)
    organization_id: Mapped[int] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), default=1, index=True
    )

    rating_attacker: Mapped[float] = mapped_column(default=1600.0)
    rating_defender: Mapped[float] = mapped_column(default=1600.0)
    rating_singles: Mapped[float] = mapped_column(default=1600.0)
    games_attacker: Mapped[int] = mapped_column(default=0)
    games_defender: Mapped[int] = mapped_column(default=0)
    games_singles: Mapped[int] = mapped_column(default=0)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deactivation_pending: Mapped[bool] = mapped_column(default=False, server_default=text("0"))
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    __table_args__ = (CheckConstraint("role IN ('admin', 'moderator', 'user')", name="role_valid"),)


class Session(Base):
    __tablename__ = "sessions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    user_agent: Mapped[str | None] = mapped_column(String(256), nullable=True)


class PasswordSetToken(Base):
    __tablename__ = "password_set_tokens"

    token_hash: Mapped[str] = mapped_column(String(128), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Match(Base):
    __tablename__ = "matches"

    id: Mapped[int] = mapped_column(primary_key=True)
    mode: Mapped[str] = mapped_column(String(16))
    goals_to_win: Mapped[int] = mapped_column(Integer)
    team1_score: Mapped[int] = mapped_column(Integer)
    team2_score: Mapped[int] = mapped_column(Integer)
    winner_team: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, index=True
    )
    created_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    organization_id: Mapped[int] = mapped_column(
        ForeignKey("organizations.id", ondelete="RESTRICT"), default=1, index=True
    )

    event_id: Mapped[int | None] = mapped_column(ForeignKey("tournaments.id"), index=True)
    event_name: Mapped[str | None]
    table_name: Mapped[str | None]
    assignment_id: Mapped[int | None] = mapped_column(ForeignKey("assignments.id"), unique=True)
    request_id: Mapped[str | None] = mapped_column(String(80))
    request_data: Mapped[dict | None] = mapped_column(JSON)
    voided: Mapped[bool] = mapped_column(default=False)
    version: Mapped[int] = mapped_column(default=1)

    players: Mapped[list["MatchPlayer"]] = relationship(
        back_populates="match", cascade="all, delete-orphan"
    )

    __table_args__ = (
        CheckConstraint("mode IN ('doubles', 'singles')", name="mode_valid"),
        UniqueConstraint("organization_id", "request_id"),
        CheckConstraint("winner_team IN (1, 2)", name="winner_team_valid"),
    )


class MatchPlayer(Base):
    __tablename__ = "match_players"

    match_id: Mapped[int] = mapped_column(
        ForeignKey("matches.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), primary_key=True
    )
    position: Mapped[str] = mapped_column(String(16), primary_key=True)
    team: Mapped[int] = mapped_column(Integer)
    rating_before: Mapped[float] = mapped_column()
    rating_after: Mapped[float] = mapped_column()
    rating_delta: Mapped[float] = mapped_column()

    match: Mapped[Match] = relationship(back_populates="players")

    __table_args__ = (
        CheckConstraint("team IN (1, 2)", name="mp_team_valid"),
        CheckConstraint(
            "position IN ('attacker', 'defender', 'singles')", name="mp_position_valid"
        ),
        Index("ix_match_players_user", "user_id"),
    )


class Setting(Base):
    __tablename__ = "settings"

    organization_id: Mapped[int] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(String(256))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class Tournament(Base):
    __tablename__ = "tournaments"

    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    tables: Mapped[list[str]] = mapped_column(JSON)
    goals: Mapped[int]
    target: Mapped[int]
    dispatch_mode: Mapped[str] = mapped_column(default="immediate", server_default="immediate")
    state: Mapped[str] = mapped_column(default="draft")
    draw_version: Mapped[int] = mapped_column(default=2, server_default="2")
    ranking_rule: Mapped[str] = mapped_column(default="win_rate", server_default="win_rate")
    attendance_field: Mapped[list[int] | None] = mapped_column(JSON(none_as_null=True))
    hold_until: Mapped[datetime | None]
    hold_reason: Mapped[str | None]
    created_at: Mapped[datetime | None]
    archived_at: Mapped[datetime | None]
    voided_at: Mapped[datetime | None]
    voided_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    void_reason: Mapped[str | None]


class Entrant(Base):
    __tablename__ = "entrants"

    tournament_id: Mapped[int] = mapped_column(ForeignKey("tournaments.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    withdrawn: Mapped[bool] = mapped_column(default=False)
    removed: Mapped[bool] = mapped_column(default=False, server_default=text("0"))
    starter: Mapped[bool] = mapped_column(default=True, server_default=text("1"))
    scheduling_offset: Mapped[int] = mapped_column(default=0, server_default="0")
    draw_priority: Mapped[bool] = mapped_column(default=False, server_default=text("0"))
    waiting_since: Mapped[datetime] = mapped_column(default=utcnow)


class OfficeQueue(Base):
    __tablename__ = "office_queues"

    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), primary_key=True)
    enabled: Mapped[bool] = mapped_column(default=False)
    mode: Mapped[str] = mapped_column(default="doubles")


class QueueEntry(Base):
    __tablename__ = "queue_entries"

    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    waiting_since: Mapped[datetime] = mapped_column(default=utcnow)


class Assignment(Base):
    __tablename__ = "assignments"

    id: Mapped[int] = mapped_column(primary_key=True)
    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), index=True)
    tournament_id: Mapped[int | None] = mapped_column(ForeignKey("tournaments.id"), index=True)
    table_name: Mapped[str]
    mode: Mapped[str]
    goals: Mapped[int]
    players: Mapped[list[dict]] = mapped_column(JSON)
    draw: Mapped[dict] = mapped_column(JSON)
    published_at: Mapped[datetime | None]
    active: Mapped[bool] = mapped_column(default=True)

    __table_args__ = (
        Index(
            "ix_active_table",
            "organization_id",
            "table_name",
            unique=True,
            sqlite_where=text("active = 1"),
        ),
    )


class ReservedPlayer(Base):
    __tablename__ = "reserved_players"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    assignment_id: Mapped[int] = mapped_column(ForeignKey("assignments.id"), index=True)


class ResultRevision(Base):
    __tablename__ = "result_revisions"

    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[int] = mapped_column(ForeignKey("matches.id"), index=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    reason: Mapped[str]
    before: Mapped[dict] = mapped_column(JSON)
    after: Mapped[dict] = mapped_column(JSON)


class ImportReceipt(Base):
    __tablename__ = "import_receipts"

    organization_id: Mapped[int] = mapped_column(ForeignKey("organizations.id"), primary_key=True)
    digest: Mapped[str]
    count: Mapped[int]
