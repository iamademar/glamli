"""Auth endpoints: anonymous session start, logout, me.

There is no account path. A participant is identity-less by construction —
there is no sign-up or login endpoint to disable, and no password to store.

CSRF posture: the app is same-origin (Vite proxies /api in dev; one origin in
compose), the session cookie is SameSite=Lax so browsers omit it on cross-site
POSTs, every state-changing endpoint is a POST/PUT/PATCH, and CORS is a strict
allowlist. That combination is why there is no separate CSRF token.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.config import settings
from app.db.session import get_session
from app.models.user import User
from app.schemas.auth import (
    AnonymousStartRequest,
    UpdateMeRequest,
    UserResponse,
)
from app.services import auth_service

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _to_user(user: User) -> UserResponse:
    return UserResponse(
        id=user.id,
        email=user.email,
        name=user.name,
        ml_expertise=user.ml_expertise,
        ml_experience_note=user.ml_experience_note,
        created_at=user.created_at,
    )


def _set_session_cookie(response: Response, raw_token: str) -> None:
    response.set_cookie(
        key=settings.session_cookie_name,
        value=raw_token,
        max_age=settings.session_max_age_seconds,
        httponly=True,
        samesite="lax",
        secure=settings.environment != "development",
        path="/",
    )


@router.post(
    "/anonymous", response_model=UserResponse, status_code=status.HTTP_201_CREATED
)
async def start_anonymous(
    body: AnonymousStartRequest,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> UserResponse:
    """Start an anonymous study session: create an identity-less participant and
    set the session cookie (signing in, without any account). This is the app's
    only entry point."""
    user = await auth_service.create_anonymous_participant(
        session,
        ml_expertise=body.ml_expertise,
        ml_experience_note=body.ml_experience_note,
    )
    raw_token = await auth_service.create_auth_session(session, user)
    _set_session_cookie(response, raw_token)
    return _to_user(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request, response: Response, session: AsyncSession = Depends(get_session)
) -> None:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if raw_token:
        await auth_service.revoke_auth_session(session, raw_token)
    response.delete_cookie(key=settings.session_cookie_name, path="/")


@router.get("/me", response_model=UserResponse)
async def me(user: User = Depends(get_current_user)) -> UserResponse:
    return _to_user(user)


@router.patch("/me", response_model=UserResponse)
async def update_me(
    body: UpdateMeRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> UserResponse:
    user = await auth_service.update_ml_expertise(session, user, body.ml_expertise)
    return _to_user(user)
