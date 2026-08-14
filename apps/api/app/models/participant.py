"""Participant identity is split from interaction data (master §16).

``Participant`` carries only a pseudonymous code and lives with the interaction
data. ``ParticipantIdentity`` carries the linkable identity (email/name) and is
kept separate. In production this would be a separate database/schema with its
own access controls; for local development it is a distinct table only, but the
boundary is explicit and must be preserved.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Participant(Base):
    __tablename__ = "participants"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    participant_code: Mapped[str] = mapped_column(String, unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class ParticipantIdentity(Base):
    """SEPARATE from interaction data (master §16). Holds linkable PII.

    Do not join this against interaction tables in research exports. This table
    would be a separate DB/schema in production.
    """

    __tablename__ = "participant_identities"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    participant_code: Mapped[str] = mapped_column(String, unique=True, index=True)
    email: Mapped[str | None] = mapped_column(String, nullable=True)
    full_name: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
