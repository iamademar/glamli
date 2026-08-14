"""Version-manifest tables (master §12, §19).

Records the application and prompt versions in effect, so every session can be
tied to a reproducible build. Seeded from settings on startup.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ApplicationVersion(Base):
    __tablename__ = "application_versions"

    version: Mapped[str] = mapped_column(String, primary_key=True)
    git_commit: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class PromptVersion(Base):
    __tablename__ = "prompt_versions"

    version: Mapped[str] = mapped_column(String, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
