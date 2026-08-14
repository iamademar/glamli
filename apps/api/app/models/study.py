"""Study lifecycle tables: sessions, condition runs, task attempts (master §12).

``StudySession.current_stage`` is the value session-resume restores. The boolean
gating columns on ``TaskAttempt`` back the workflow blocking rules (master §5.1).
Columns for artefacts that arrive in later slices (dataset, experiment plan,
model run) are nullable here so the state machine can read them before those
slices exist.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class StudySession(Base):
    __tablename__ = "study_sessions"
    __table_args__ = (
        # One *active* session per project; completed sessions accumulate freely.
        Index(
            "uq_study_sessions_project_active",
            "project_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)  # session_…
    participant_code: Mapped[str] = mapped_column(
        ForeignKey("participants.participant_code"), index=True
    )
    # Null on legacy token-era rows; every session created via projects has one.
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id"), nullable=True, index=True
    )
    condition: Mapped[str] = mapped_column(String)
    dataset_id: Mapped[str | None] = mapped_column(String, nullable=True)
    current_stage: Mapped[str] = mapped_column(String, default="upload")
    status: Mapped[str] = mapped_column(String, default="active")  # active|completed
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    application_version: Mapped[str] = mapped_column(String)
    prompt_version: Mapped[str] = mapped_column(String)


class ConditionRun(Base):
    __tablename__ = "condition_runs"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # condition_…
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    condition: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(String, default="pending")  # pending|active|completed
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class TaskAttempt(Base):
    __tablename__ = "task_attempts"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # task_…
    condition_run_id: Mapped[str] = mapped_column(
        ForeignKey("condition_runs.id"), index=True
    )
    task_code: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(
        String, default="pending"
    )  # pending|active|completed|abandoned
    started_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    completed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Gating columns for the predict→complete blocking rule (master §5.1).
    confidence_recorded: Mapped[bool] = mapped_column(Boolean, default=False)
    satisfaction_recorded: Mapped[bool] = mapped_column(Boolean, default=False)
