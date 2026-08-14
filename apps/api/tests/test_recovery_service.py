"""Recovery agent limit-enforcement tests (plan 10, master §5.7).

The hard limits (≤1 automatic retry per operation, ≤2 total per model run) are enforced
deterministically by ``recovery_service``, not the LLM — so they are tested directly
against the ``recovery_attempts`` table with no model in the loop. The agent's LLM call
itself is covered where it is exercised (the predict/explainer path); here we lock the
budget arithmetic the worker depends on.
"""

from __future__ import annotations

import pytest
from glamli_contracts import RecoveryDecision

from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import ModelRun
from app.models.participant import Participant
from app.models.study import StudySession
from app.services import recovery_service

pytestmark = pytest.mark.asyncio


async def _seed_run(session) -> str:
    pcode = f"P{ids.new_participant_id()[-6:]}"
    session.add(Participant(id=ids.new_participant_id(), participant_code=pcode))
    await session.flush()
    sid = ids.new_session_id()
    session.add(
        StudySession(
            id=sid, participant_code=pcode, condition="GLAMLI",
            application_version="t", prompt_version="t",
        )
    )
    await session.flush()
    did = ids.new_dataset_id()
    session.add(
        Dataset(id=did, study_session_id=sid, weka_name=f"{sid}_ds", original_filename="x.csv", status="ready")
    )
    await session.flush()
    pid = f"{ids.new_experiment_plan_id()}_v1"
    session.add(
        ExperimentPlanRow(
            id=pid, dataset_id=did, study_session_id=sid, version=1,
            task_type="classification", target_column="y",
            primary_metric="accuracy", evaluation_method="cross_validation", confirmed=True,
        )
    )
    await session.flush()
    rid = ids.new_model_run_id()
    session.add(
        ModelRun(
            id=rid, experiment_plan_id=pid, dataset_id=did, study_session_id=sid,
            status="failed", error_code="NO_MODEL",
        )
    )
    await session.commit()
    return rid


def _decision(action="retry") -> RecoveryDecision:
    return RecoveryDecision(
        diagnosis="a model failed to train",
        recovery_action=action,
        affected_column=None,
        requires_confirmation=False,
        user_message="Let me try that again.",
    )


async def test_first_attempt_is_allowed(db_session):
    rid = await _seed_run(db_session)
    assert await recovery_service.may_retry(db_session, rid, "execution") is True


async def test_one_retry_per_operation_is_the_limit(db_session):
    rid = await _seed_run(db_session)
    # Record one attempt for this operation → its single automatic retry is used up.
    await recovery_service.record_attempt(
        db_session, model_run_id=rid, operation="execution",
        error_code="NO_MODEL", decision=_decision(), succeeded=None,
    )
    assert await recovery_service.may_retry(db_session, rid, "execution") is False


async def test_two_attempts_per_run_is_the_ceiling(db_session):
    rid = await _seed_run(db_session)
    # Two attempts across *different* operations exhaust the per-run budget, even though
    # neither operation used its own per-op retry twice.
    await recovery_service.record_attempt(
        db_session, model_run_id=rid, operation="training",
        error_code="TRAINING_FAILED", decision=_decision(), succeeded=False,
    )
    await recovery_service.record_attempt(
        db_session, model_run_id=rid, operation="evaluation",
        error_code="EVALUATION_FAILED", decision=_decision(), succeeded=False,
    )
    # A fresh, never-retried operation is still blocked because the run is out of budget.
    assert await recovery_service.may_retry(db_session, rid, "diagnostics") is False


async def test_attempt_number_increments_per_operation(db_session):
    rid = await _seed_run(db_session)
    first = await recovery_service.record_attempt(
        db_session, model_run_id=rid, operation="execution",
        error_code="NO_MODEL", decision=_decision(), succeeded=False,
    )
    second = await recovery_service.record_attempt(
        db_session, model_run_id=rid, operation="execution",
        error_code="NO_MODEL", decision=_decision(), succeeded=False,
    )
    assert first.attempt_number == 1
    assert second.attempt_number == 2


async def test_limit_constants_match_the_spec():
    # Master §5.7: 1 automatic retry per operation, 2 total per run.
    assert recovery_service.MAX_RETRIES_PER_OPERATION == 1
    assert recovery_service.MAX_ATTEMPTS_PER_RUN == 2
