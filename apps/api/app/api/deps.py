"""Shared request dependencies: the authenticated user and owned resources.

``get_current_user`` reads the HttpOnly session cookie and resolves it to a
live user (401 otherwise). ``get_owned_session`` is for routes with a
``session_id`` path param; it 404s (not 403s) on a session that exists but
belongs to someone else, so ids can't be enumerated — same detail string as a
genuinely missing session.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.session import get_session
from app.models.study import StudySession
from app.models.user import User
from app.services import auth_service, study_service


async def get_current_user(
    request: Request, session: AsyncSession = Depends(get_session)
) -> User:
    raw_token = request.cookies.get(settings.session_cookie_name)
    user = None
    if raw_token:
        user = await auth_service.resolve_user(session, raw_token)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="not authenticated")
    return user


async def get_owned_session(
    session_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> StudySession:
    study_session = await study_service.get_session_by_id(session, session_id)
    if study_session is None or study_session.participant_code != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="study session not found")
    return study_session
