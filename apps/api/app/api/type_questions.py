"""Type-tab follow-up questions endpoint (Domain column modal).

``POST /api/type-questions`` runs the read-only Type questions agent for ONE column at
ONE effective type and returns the clickable follow-up questions shown under the Type
tab. Questions only; the answer is produced live by ``POST /api/chat`` when the user
sends one. Mirrors the Explore questions endpoint's validation and error mapping, with
one addition: an unknown column is rejected before any LLM spend.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.agents import TypeQuestionsRequest, TypeQuestionsResponse
from app.services import (
    authz,
    type_questions_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/type-questions", tags=["agents"])


@router.post("", response_model=TypeQuestionsResponse)
async def create_type_questions(
    body: TypeQuestionsRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> TypeQuestionsResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        questions = await type_questions_service.generate_questions(
            session,
            dataset=dataset,
            column=body.column,
            weka_type=body.weka_type,
            study_session_id=body.study_session_id,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "domain",
        )
    except type_questions_service.UnknownColumnError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except type_questions_service.TypeQuestionsError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not produce follow-up questions: {exc}",
        ) from exc

    return TypeQuestionsResponse(questions=questions)
