"""Explore follow-up questions endpoint (master §5.3).

``POST /api/explore-questions`` runs the read-only Explore questions agent over a real
dataset and returns the clickable follow-up questions shown beside each column and
data-quality tile on the Explore screen — grouped by scope, in one response (no SSE).
Questions only; the answer is produced live by ``POST /api/chat`` when the user sends
one. Mirrors the Dataset Orientation endpoint's validation and error mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.agents import ExploreQuestionsRequest, ExploreQuestionsResponse
from app.services import (
    authz,
    explore_questions_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/explore-questions", tags=["agents"])


@router.post("", response_model=ExploreQuestionsResponse)
async def create_explore_questions(
    body: ExploreQuestionsRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExploreQuestionsResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        grouped = await explore_questions_service.generate_questions(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "explore",
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except explore_questions_service.ExploreQuestionsError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not produce follow-up questions: {exc}",
        ) from exc

    return ExploreQuestionsResponse(columns=grouped["columns"], tiles=grouped["tiles"])
