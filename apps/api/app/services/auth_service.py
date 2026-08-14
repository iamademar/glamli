"""Anonymous participant + cookie-session lifecycle: start, resolve, revoke.

There are no accounts, so there is no sign-up, no login, and no password to
hash: a participant is created identity-less and identified only by the session
cookie. Only the sha256 of that token is stored, so a DB read never yields a
usable credential.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core import ids
from app.core.time import utc_now
from app.models.participant import Participant
from app.models.user import AuthSession, User


def _token_hash(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode()).hexdigest()


def _clean_note(note: str | None) -> str | None:
    """Trim an optional free-text note; empty/whitespace becomes NULL."""
    if note is None:
        return None
    trimmed = note.strip()
    return trimmed or None


async def create_anonymous_participant(
    session: AsyncSession, *, ml_expertise: str, ml_experience_note: str | None = None
) -> User:
    """Create an anonymous study participant: a ``User`` with no identity
    (email/name/password all NULL) plus the ``participants`` row that anchors the
    ``participant_code`` FK chain (code = user id). No ``ParticipantIdentity``
    row — there is no PII to isolate (master §16)."""
    user = User(
        id=ids.new_user_id(),
        email=None,
        name=None,
        password_hash=None,
        ml_expertise=ml_expertise,
        ml_experience_note=_clean_note(ml_experience_note),
    )
    session.add(user)
    session.add(Participant(id=ids.new_participant_id(), participant_code=user.id))
    await session.commit()
    await session.refresh(user)
    return user


async def update_ml_expertise(session: AsyncSession, user: User, ml_expertise: str) -> User:
    user.ml_expertise = ml_expertise
    await session.commit()
    await session.refresh(user)
    return user


async def create_auth_session(session: AsyncSession, user: User) -> str:
    """Persist a session row and return the raw cookie token (never stored)."""
    raw_token = secrets.token_urlsafe(32)
    session.add(
        AuthSession(
            id=ids.new_auth_session_id(),
            user_id=user.id,
            token_hash=_token_hash(raw_token),
            expires_at=utc_now() + timedelta(seconds=settings.session_max_age_seconds),
        )
    )
    await session.commit()
    return raw_token


async def resolve_user(session: AsyncSession, raw_token: str) -> User | None:
    """Cookie token → user, if the session is live (not expired, not revoked)."""
    row = await session.execute(
        select(User, AuthSession)
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(AuthSession.token_hash == _token_hash(raw_token))
    )
    pair = row.first()
    if pair is None:
        return None
    user, auth_session = pair
    if auth_session.revoked_at is not None or auth_session.expires_at <= utc_now():
        return None
    return user


async def revoke_auth_session(session: AsyncSession, raw_token: str) -> None:
    """Idempotent: unknown or already-revoked tokens are a no-op."""
    auth_session = await session.scalar(
        select(AuthSession).where(AuthSession.token_hash == _token_hash(raw_token))
    )
    if auth_session is None or auth_session.revoked_at is not None:
        return
    auth_session.revoked_at = utc_now()
    await session.commit()
