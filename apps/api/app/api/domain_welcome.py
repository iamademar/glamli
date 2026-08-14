"""Domain welcome endpoint (master §8 Stage 2).

``POST /api/domain-welcome`` seeds the Stage 2 welcome chat message for a dataset's
session, WITHOUT running the column-descriptions agent. It exists because /domain can
now enter on a draft-cache hit — the per-column draft may have been written by
/explore, so the descriptions LLM (which normally seeds the greeting) never runs. The
seed is idempotent: a second call is a silent no-op and returns ``welcomeCreated``
False. Mirrors the column-descriptions endpoint's auth + validation.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.domain import DomainWelcomeRequest, DomainWelcomeResponse
from app.services import authz, column_descriptions_service

router = APIRouter(prefix="/api/domain-welcome", tags=["agents"])


@router.post("", response_model=DomainWelcomeResponse)
async def create_domain_welcome(
    body: DomainWelcomeRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> DomainWelcomeResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    welcome_text, welcome_created = await column_descriptions_service.seed_domain_welcome(
        session,
        dataset=dataset,
        study_session_id=body.study_session_id,
        task_attempt_id=body.task_attempt_id,
        participant_code=study_session.participant_code,
    )
    return DomainWelcomeResponse(
        welcome_text=welcome_text if welcome_created else None,
        welcome_created=welcome_created,
    )
