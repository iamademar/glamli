"""Column groups endpoint (slice 10 follow-up, master §8 Stage 5).

``POST /api/column-groups`` runs the read-only column-groups agent over a real dataset and
returns its input columns clustered into a few named sections, used to organize the Predict
form instead of showing one flat list of fields. One call per dataset (the frontend seeds
it once and caches it). Mirrors the column-descriptions endpoint's validation and error
mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.domain import ColumnGroupOut, ColumnGroupsRequest, ColumnGroupsResponse
from app.services import (
    authz,
    column_groups_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/column-groups", tags=["agents"])


@router.post("", response_model=ColumnGroupsResponse)
async def create_column_groups(
    body: ColumnGroupsRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ColumnGroupsResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        result = await column_groups_service.generate_groups(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            target_column=body.target_column,
            excluded_columns=body.excluded_columns,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "predict",
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except column_groups_service.ColumnGroupsError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not group the columns: {exc}",
        ) from exc

    return ColumnGroupsResponse(
        groups=[ColumnGroupOut(name=name, columns=cols) for name, cols in result.groups],
    )
