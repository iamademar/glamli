"""Explore column narratives endpoint (master §5.3).

``POST /api/explore-column-narratives`` runs the read-only Explore column
narratives agent over a real dataset and returns a tone-adjusted description per
column, shown at the top of the Explore column modal. Mirrors the Explore
follow-up questions endpoint's validation and error mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.agents import (
    ColumnNarrativeView,
    ExploreColumnNarrativesRequest,
    ExploreColumnNarrativesResponse,
)
from app.services import (
    authz,
    explore_column_narratives_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/explore-column-narratives", tags=["agents"])


@router.post("", response_model=ExploreColumnNarrativesResponse)
async def create_explore_column_narratives(
    body: ExploreColumnNarrativesRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExploreColumnNarrativesResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        descriptions = await explore_column_narratives_service.generate_narratives(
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
    except explore_column_narratives_service.ExploreColumnNarrativesError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not produce column descriptions: {exc}",
        ) from exc

    return ExploreColumnNarrativesResponse(
        descriptions={
            column: ColumnNarrativeView.model_validate(data)
            for column, data in descriptions.items()
        }
    )
