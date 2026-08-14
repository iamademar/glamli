"""Column descriptions endpoint (plan 07 follow-up, master §8 Stage 2).

``POST /api/column-descriptions`` runs the read-only column-descriptions agent over a real
dataset and returns one drafted plain-language note per column, used to pre-fill the Domain
stage's per-column cards so a participant edits rather than writes from scratch. One call
per dataset (the frontend seeds it once). Mirrors the Explore questions endpoint's
validation and error mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.domain import ColumnDescriptionsRequest, ColumnDescriptionsResponse
from app.services import (
    authz,
    column_descriptions_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/column-descriptions", tags=["agents"])


@router.post("", response_model=ColumnDescriptionsResponse)
async def create_column_descriptions(
    body: ColumnDescriptionsRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ColumnDescriptionsResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        result = await column_descriptions_service.generate_descriptions(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "domain",
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except column_descriptions_service.ColumnDescriptionsError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not draft column notes: {exc}",
        ) from exc

    return ColumnDescriptionsResponse(
        descriptions=result.descriptions,
        welcome_text=result.welcome_text,
        welcome_created=result.welcome_created,
    )
