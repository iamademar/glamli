"""Ownership checks: resolve a resource AND verify it belongs to the user.

Every workflow resource chains back to a study session, and a session belongs
to the user whose id is its ``participant_code`` (set at project/session
creation). Each helper 404s — with the same detail an actually-missing resource
produces — when the row is absent OR owned by someone else, so resource ids
can't be enumerated. Used from endpoints that receive ids in bodies/query/form
(where a path dependency can't reach); ``deps.get_owned_session`` covers the
path-param case.
"""

from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan
from app.models.model_run import ModelRun
from app.models.prediction import Prediction
from app.models.study import ConditionRun, StudySession, TaskAttempt
from app.models.user import User


def _not_found(what: str) -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, detail=f"{what} not found")


async def require_owned_session(
    session: AsyncSession, user: User, study_session_id: str
) -> StudySession:
    study_session = await session.get(StudySession, study_session_id)
    if study_session is None or study_session.participant_code != user.id:
        raise _not_found("study session")
    return study_session


async def require_owned_dataset(
    session: AsyncSession, user: User, dataset_id: str
) -> Dataset:
    dataset = await session.get(Dataset, dataset_id)
    if dataset is None:
        raise _not_found("dataset")
    try:
        await require_owned_session(session, user, dataset.study_session_id)
    except HTTPException:
        raise _not_found("dataset") from None
    return dataset


async def require_owned_plan(
    session: AsyncSession, user: User, plan_id: str
) -> ExperimentPlan:
    plan = await session.get(ExperimentPlan, plan_id)
    if plan is None:
        raise _not_found("experiment plan")
    try:
        await require_owned_session(session, user, plan.study_session_id)
    except HTTPException:
        raise _not_found("experiment plan") from None
    return plan


async def require_owned_run(session: AsyncSession, user: User, run_id: str) -> ModelRun:
    run = await session.get(ModelRun, run_id)
    if run is None:
        raise _not_found("model run")
    try:
        await require_owned_session(session, user, run.study_session_id)
    except HTTPException:
        raise _not_found("model run") from None
    return run


async def require_owned_condition_run(
    session: AsyncSession, user: User, condition_run_id: str
) -> ConditionRun:
    run = await session.get(ConditionRun, condition_run_id)
    if run is None:
        raise _not_found("condition run")
    try:
        await require_owned_session(session, user, run.study_session_id)
    except HTTPException:
        raise _not_found("condition run") from None
    return run


async def require_owned_prediction(
    session: AsyncSession, user: User, prediction_id: str
) -> Prediction:
    prediction = await session.get(Prediction, prediction_id)
    if prediction is None:
        raise _not_found("prediction")
    try:
        await require_owned_session(session, user, prediction.study_session_id)
    except HTTPException:
        raise _not_found("prediction") from None
    return prediction


async def require_owned_task(
    session: AsyncSession, user: User, task_attempt_id: str
) -> TaskAttempt:
    task = await session.get(TaskAttempt, task_attempt_id)
    if task is None:
        raise _not_found("task attempt")
    try:
        await require_owned_condition_run(session, user, task.condition_run_id)
    except HTTPException:
        raise _not_found("task attempt") from None
    return task
