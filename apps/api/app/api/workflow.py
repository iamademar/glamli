"""Workflow-state endpoint: tells the frontend rail what is reachable and why
something is blocked (master §5.1).

The WorkflowState is assembled from the session plus the artefact flags. Flags for
artefacts that arrive in later slices (task_type/target in Domain slice 07,
confirmed plan in slice 08, trained model in slice 09) are read where they exist
and default to False/None otherwise — so forward stages are correctly blocked
until their slice is built.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_owned_session
from app.db.session import get_session
from app.models.study import StudySession
from app.schemas.workflow import WorkflowStateResponse
from app.services import (
    confidence_probe_service,
    dataset_service,
    domain_spec_service,
    experiment_plan_service,
    model_run_service,
)
from app.workflow.state_machine import WorkflowState, allowed_transitions

router = APIRouter(prefix="/api/study-sessions", tags=["workflow"])


@router.get("/{session_id}/workflow", response_model=WorkflowStateResponse)
async def get_workflow_state(
    study_session: StudySession = Depends(get_owned_session),
    session: AsyncSession = Depends(get_session),
) -> WorkflowStateResponse:
    session_id = study_session.id

    # The domain slice (07) populates task_type/target_column from the latest
    # persisted spec for the session's most-recent dataset, so the domain→setup gate
    # reports correctly. The setup slice (08) populates experiment_plan_confirmed from
    # the latest experiment plan, so the setup→run gate reports correctly. The run
    # slice (09) populates model_trained from a completed model run, so the run→predict
    # gate reports correctly.
    task_type: str | None = None
    target_column: str | None = None
    experiment_plan_confirmed = False
    model_trained = False
    # The ids behind those flags, returned so a client whose local state was reset can
    # rebuild it from the server (see WorkflowStateResponse).
    dataset_id: str | None = None
    experiment_plan_id: str | None = None
    model_run_id: str | None = None
    # confidence_recorded still reflects whether a probe was recorded (session-scoped,
    # not dataset-scoped), but it no longer gates predict→complete — confidence is
    # measured outside the app now (see WorkflowState._block_complete).
    confidence_recorded = await confidence_probe_service.has_recorded(
        session, study_session_id=session_id
    )
    dataset = await dataset_service.get_latest_for_session(session, session_id)
    if dataset is not None:
        dataset_id = dataset.id
        spec = await domain_spec_service.get_latest(session, dataset.id)
        if spec is not None:
            task_type = spec.task_type
            target_column = spec.target_column
        # Confirmed-authoritative: a newer *unconfirmed* proposal must not re-lock the
        # Run stage after the user confirmed a plan. For the same reason only a
        # confirmed plan's id is handed back — a client that ran an unconfirmed one
        # would just get a 409.
        confirmed_plan = await experiment_plan_service.get_latest_confirmed(
            session, dataset.id
        )
        experiment_plan_confirmed = confirmed_plan is not None
        experiment_plan_id = confirmed_plan.id if confirmed_plan is not None else None
        model_run_id = await model_run_service.latest_completed_run_id(
            session, study_session_id=session_id, dataset_id=dataset.id
        )
        model_trained = model_run_id is not None

    state = WorkflowState(
        current_stage=study_session.current_stage,
        task_type=task_type,
        target_column=target_column,
        experiment_plan_confirmed=experiment_plan_confirmed,
        model_trained=model_trained,
        confidence_recorded=confidence_recorded,
        satisfaction_recorded=False,
    )
    result = allowed_transitions(state)
    return WorkflowStateResponse(
        current_stage=study_session.current_stage,
        allowed_transitions=result.allowed,
        blocked=result.blocked,
        dataset_id=dataset_id,
        experiment_plan_id=experiment_plan_id,
        model_run_id=model_run_id,
    )
