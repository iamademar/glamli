"""Project table: a user-owned workspace wrapping the ML workflow.

A project belongs to a user and owns study sessions (``study_sessions.project_id``);
everything downstream (datasets, plans, model runs, predictions, chat) already
hangs off ``study_session_id``, so scoping the session to a project scopes the
whole workflow. One *active* session per project at a time (partial unique index
on study_sessions); opening a completed project starts a fresh session.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # project_…
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
