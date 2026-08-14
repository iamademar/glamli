"""Study-session endpoints (master §13).

Sessions are created via ``POST /api/projects`` / ``.../open`` (see
api/projects.py); these endpoints read and advance an existing session. All of
them require the signed-in owner (``get_owned_session`` 404s on foreign ids).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_owned_session
from app.db.session import get_session
from app.models.study import StudySession
from app.schemas.study import (
    CompleteResponse,
    SessionStateResponse,
    SetStageRequest,
)
from app.services import study_service
from app.workflow.state_machine import IllegalTransition

router = APIRouter(prefix="/api/study-sessions", tags=["study-sessions"])


def _to_state(study_session, resumed: bool) -> SessionStateResponse:
    return SessionStateResponse.from_model(study_session, resumed)


@router.get("/{session_id}", response_model=SessionStateResponse)
async def get_session_state(
    study_session: StudySession = Depends(get_owned_session),
) -> SessionStateResponse:
    return _to_state(study_session, resumed=False)


@router.patch("/{session_id}/stage", response_model=SessionStateResponse)
async def set_session_stage(
    body: SetStageRequest,
    study_session: StudySession = Depends(get_owned_session),
    session: AsyncSession = Depends(get_session),
) -> SessionStateResponse:
    try:
        study_session = await study_service.set_session_stage(session, study_session, body.stage)
    except IllegalTransition as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=exc.reason) from exc
    return _to_state(study_session, resumed=False)


@router.post("/{session_id}/complete", response_model=CompleteResponse)
async def complete_session(
    study_session: StudySession = Depends(get_owned_session),
    session: AsyncSession = Depends(get_session),
) -> CompleteResponse:
    study_session = await study_service.complete_session(session, study_session)
    return CompleteResponse(id=study_session.id, status=study_session.status)
