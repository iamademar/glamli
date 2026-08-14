"""Worker recovery-loop integration (plan 10, master §5.7).

Drives ``worker.process_run`` against a WEKA that always fails training, so the executor
raises ``NO_MODEL`` every time. The Recovery agent (mocked to choose ``retry``) is
consulted, the worker retries within budget, and once the hard limit is hit the run
fails — with the ``recovery_attempts`` audit rows to prove it. This is the end-to-end
check that the limits are enforced by the worker, not the model.
"""

from __future__ import annotations

import pytest
from glamli_contracts import RecoveryDecision
from helpers import sign_up
from sqlalchemy import func, select

from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import ModelRun
from app.models.recovery_attempt import RecoveryAttempt
from app.models.study import StudySession
from app.services import model_run_service as svc
from app.services import recovery_service, weka_mcp

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def _worker_session_on_test_db(engine, monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app import worker

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    monkeypatch.setattr(worker, "SessionLocal", factory)


async def _seed(session, client):
    # The signed-up user owns everything seeded below (participant_code = user id).
    pcode = (await sign_up(client))["id"]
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
        Dataset(
            id=did, study_session_id=sid, weka_name=f"{sid}_ds",
            original_filename="x.csv", status="ready",
            attributes=[
                {"name": "x1", "type": "numeric"},
                {"name": "y", "type": "nominal", "values": ["a", "b"]},
            ],
        )
    )
    await session.flush()
    pid = f"{ids.new_experiment_plan_id()}_v1"
    session.add(
        ExperimentPlanRow(
            id=pid, dataset_id=did, study_session_id=sid, version=1,
            task_type="classification", target_column="y",
            primary_metric="accuracy", evaluation_method="cross_validation",
            confirmed=True, candidate_model_ids=["baseline", "interpretable_tree"],
        )
    )
    await session.commit()
    return sid, pid


def _fake_weka_all_fail(monkeypatch):
    async def fake(name, args):
        if name == "weka_train":
            raise weka_mcp.WekaMcpError("train boom", tool="weka_train")
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake)


def _patch_recovery_retry(monkeypatch):
    async def fake_decide(session, **kwargs):
        return RecoveryDecision(
            diagnosis="every model failed to train",
            recovery_action="retry",
            affected_column=None,
            requires_confirmation=False,
            user_message="Let me try that once more.",
        )

    monkeypatch.setattr(recovery_service, "decide", fake_decide)


async def test_worker_retries_then_stops_at_the_limit(client, db_session, monkeypatch):
    from app import worker

    sid, pid = await _seed(db_session, client)
    _fake_weka_all_fail(monkeypatch)
    _patch_recovery_retry(monkeypatch)

    await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    # process_run mutated the run in its own session; drop this session's cached copies so
    # the reads below see the committed state, not stale identity-map instances.
    db_session.expire_all()

    # The run ends failed (NO_MODEL) after the bounded retries — it does not loop forever.
    run = await db_session.scalar(
        select(ModelRun).where(ModelRun.study_session_id == sid)
    )
    assert run.status == "failed"
    assert run.error_code == "NO_MODEL"

    # Exactly one recovery attempt was recorded for the single operation (its 1 automatic
    # retry), and it is marked as not succeeded — the hard limit held.
    total = await db_session.scalar(
        select(func.count()).select_from(RecoveryAttempt).where(RecoveryAttempt.model_run_id == run.id)
    )
    assert total == recovery_service.MAX_RETRIES_PER_OPERATION == 1
    attempt = await db_session.scalar(
        select(RecoveryAttempt).where(RecoveryAttempt.model_run_id == run.id)
    )
    assert attempt.recovery_action == "retry"
    assert attempt.succeeded is False

    # Candidate rows are written only at the terminal failure — the in-loop retry must not
    # duplicate them. Exactly one row per model_id, all failed.
    candidates = await svc.get_candidates(db_session, run.id)
    model_ids = [c.model_id for c in candidates]
    assert sorted(model_ids) == ["baseline", "interpretable_tree"]
    assert all(c.failed for c in candidates)


async def test_no_recovery_when_agent_not_consulted_for_structural_error(client, db_session, monkeypatch):
    """A non-recoverable executor code (e.g. an unapproved model) is failed directly with
    no recovery attempt — the agent is only consulted for recoverable failures."""
    from app import worker

    sid, pid = await _seed(db_session, client)

    # Break the plan so validation raises UNAPPROVED_MODEL (a structural, non-recoverable
    # code) rather than a training failure.
    plan_row = await db_session.scalar(
        select(ExperimentPlanRow).where(ExperimentPlanRow.study_session_id == sid)
    )
    plan_row.candidate_model_ids = ["baseline", "deep_neural_net"]
    await db_session.commit()

    await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    db_session.expire_all()
    run = await db_session.scalar(select(ModelRun).where(ModelRun.study_session_id == sid))
    assert run.status == "failed"
    assert run.error_code == "UNAPPROVED_MODEL"
    total = await db_session.scalar(
        select(func.count()).select_from(RecoveryAttempt).where(RecoveryAttempt.model_run_id == run.id)
    )
    assert total == 0
