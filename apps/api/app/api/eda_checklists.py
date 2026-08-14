"""EDA Checklist endpoint (master §5.3).

``POST /api/eda-checklists`` runs the read-only EDA Checklist agent over a real
dataset and returns the composed four-question checklist card in one response (no
SSE). The card's tone is resolved per-participant from ``User.ml_expertise`` (see
``app.agents.tone``). An LLM failure does not fail the request — the service falls
back to a deterministic card; only WEKA transport failures map to 502.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.agents import (
    EdaChecklistOut,
    EdaChecklistRequest,
    EdaChecklistResponse,
)
from app.services import (
    authz,
    eda_checklist_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/eda-checklists", tags=["agents"])


@router.post("", response_model=EdaChecklistResponse)
async def create_eda_checklist(
    body: EdaChecklistRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> EdaChecklistResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        message, checklist = await eda_checklist_service.build_checklist(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "upload",
        )
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    return EdaChecklistResponse(
        message_id=message.id,
        created_at=message.created_at,
        checklist=EdaChecklistOut.from_contract(checklist),
    )
