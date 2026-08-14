"""Task-attempt lifecycle endpoints (master §13)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.study import TaskAttemptResponse
from app.services import authz, study_service

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


def _to_response(task) -> TaskAttemptResponse:
    return TaskAttemptResponse(
        id=task.id,
        condition_run_id=task.condition_run_id,
        task_code=task.task_code,
        status=task.status,
    )


@router.post("/{task_attempt_id}/start", response_model=TaskAttemptResponse)
async def start_task(
    task_attempt_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> TaskAttemptResponse:
    task = await authz.require_owned_task(session, user, task_attempt_id)
    task = await study_service.set_task_attempt_status(session, task, "active")
    return _to_response(task)


@router.post("/{task_attempt_id}/complete", response_model=TaskAttemptResponse)
async def complete_task(
    task_attempt_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> TaskAttemptResponse:
    task = await authz.require_owned_task(session, user, task_attempt_id)
    task = await study_service.set_task_attempt_status(session, task, "completed")
    return _to_response(task)
