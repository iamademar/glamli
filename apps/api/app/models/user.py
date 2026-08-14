"""Participant tables: users and their server-side auth sessions.

``User`` is the participant row. Each user also gets a ``participants`` row whose
``participant_code`` is the user's id, so the existing ``participant_code`` FK
chain across study/interaction tables keeps working unchanged (anonymization
for research exports happens outside the app).

There are no accounts: every participant is a ``User`` with
``email``/``name``/``password_hash`` all NULL. Those three columns are retained
(nullable, permanently unset) rather than dropped, to avoid a migration whose
downgrade could not restore data. Postgres allows many NULLs under the unique
``email`` index, so any number of participants coexist.

``AuthSession`` backs the HttpOnly session cookie: the cookie holds an opaque
random token and only its sha256 is stored here, so a DB read never yields a
usable credential. Logout sets ``revoked_at`` (real revocation, unlike a signed
cookie).

``User.ml_expertise`` is a self-reported session-start answer (master §5.8 originally
specified an LLM-driven expertise classifier; that was withdrawn — see
``app/agents/tone.py`` — and this is a deliberately simplified, static
re-entry: a fixed 3-way self-report, not an inferred assessment).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # user_…
    # Always NULL — participants are anonymous. Retained to avoid a migration.
    email: Mapped[str | None] = mapped_column(String, unique=True, index=True, nullable=True)
    name: Mapped[str | None] = mapped_column(String, nullable=True)
    password_hash: Mapped[str | None] = mapped_column(String, nullable=True)
    # beginner | intermediate | advanced — self-reported at session start.
    ml_expertise: Mapped[str] = mapped_column(String, default="beginner")
    # Optional free-text background ("courses, work projects, none") captured at
    # anonymous session start; refines agent tone within ``ml_expertise`` (see
    # app/agents/tone.py). Untrusted participant input — never NOT NULL.
    ml_experience_note: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # authsess_…
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String, unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
