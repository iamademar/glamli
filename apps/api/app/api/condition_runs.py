"""Condition-run lifecycle endpoints (master §13)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.study import ConditionRunResponse
from app.services import authz, study_service

router = APIRouter(prefix="/api/condition-runs", tags=["condition-runs"])


def _to_response(run) -> ConditionRunResponse:
    return ConditionRunResponse(
        id=run.id,
        study_session_id=run.study_session_id,
        condition=run.condition,
        status=run.status,
    )


@router.post("/{condition_run_id}/start", response_model=ConditionRunResponse)
async def start_condition_run(
    condition_run_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ConditionRunResponse:
    run = await authz.require_owned_condition_run(session, user, condition_run_id)
    run = await study_service.set_condition_run_status(session, run, "active")
    return _to_response(run)


@router.post("/{condition_run_id}/complete", response_model=ConditionRunResponse)
async def complete_condition_run(
    condition_run_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ConditionRunResponse:
    run = await authz.require_owned_condition_run(session, user, condition_run_id)
    run = await study_service.set_condition_run_status(session, run, "completed")
    return _to_response(run)
