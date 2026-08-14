"""Research telemetry events (master §11, §12 `ui_events`).

``event_id`` is unique and is the primary idempotency key for the batch endpoint;
``(participant_code, client_sequence)`` is a secondary unique guard. Inserts use
``ON CONFLICT DO NOTHING`` against these constraints, so a replayed batch is a
no-op.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    DateTime,
    Index,
    Integer,
    String,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class UiEvent(Base):
    __tablename__ = "ui_events"
    __table_args__ = (
        # event_id (unique, below) is the authoritative idempotency key. We index
        # (participant_code, client_sequence) for ordering queries but do NOT make
        # it unique: the client sequence is a per-participant monotonic counter
        # that can legitimately repeat across reloads / tabs, so a unique
        # constraint here would turn a harmless replay into a 500 on insert.
        Index("ix_ui_events_participant_seq", "participant_code", "client_sequence"),
        Index("ix_ui_events_session_server_ts", "study_session_id", "server_timestamp"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)
    event_id: Mapped[str] = mapped_column(String, unique=True, index=True)
    participant_code: Mapped[str] = mapped_column(String, index=True)
    study_session_id: Mapped[str] = mapped_column(String, index=True)
    condition_run_id: Mapped[str | None] = mapped_column(String, nullable=True)
    task_attempt_id: Mapped[str | None] = mapped_column(String, nullable=True)
    event_version: Mapped[int] = mapped_column(Integer, default=1)
    condition: Mapped[str] = mapped_column(String)
    task_code: Mapped[str | None] = mapped_column(String, nullable=True)
    stage: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_role: Mapped[str | None] = mapped_column(String, nullable=True)
    name: Mapped[str] = mapped_column(String, index=True)
    client_timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    server_timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    client_sequence: Mapped[int] = mapped_column(Integer)
    entity_id: Mapped[str | None] = mapped_column(String, nullable=True)
    payload: Mapped[dict] = mapped_column(JSONB, default=dict)
