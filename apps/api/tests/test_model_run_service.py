"""Model-run service + job-claiming tests (plan 09, master §14).

These hit the real compose Postgres (the conftest DB) because the properties under
test are database behaviours: FOR UPDATE SKIP LOCKED, per-session idempotency, and
heartbeat-based reclaim. Each test builds the FK chain (participant → session →
dataset → confirmed plan) it needs, then exercises the service.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select, text, update

from app.config import settings
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import ModelRun
from app.models.participant import Participant
from app.models.study import StudySession
from app.services import model_run_service as svc

pytestmark = pytest.mark.asyncio


async def _seed_plan(session, *, confirmed: bool = True) -> tuple[str, str, str]:
    """Insert participant → session → dataset → plan; return their ids."""
    pcode = f"P{ids.new_participant_id()[-6:]}"
    session.add(Participant(id=ids.new_participant_id(), participant_code=pcode))
    await session.flush()
    sid = ids.new_session_id()
    session.add(
        StudySession(
            id=sid,
            participant_code=pcode,
            condition="GLAMLI",
            application_version="test",
            prompt_version="test",
        )
    )
    await session.flush()
    did = ids.new_dataset_id()
    session.add(
        Dataset(
            id=did,
            study_session_id=sid,
            weka_name=f"{sid}_dataset_001",
            original_filename="iris.csv",
            status="ready",
        )
    )
    await session.flush()
    pid = f"{ids.new_experiment_plan_id()}_v1"
    session.add(
        ExperimentPlanRow(
            id=pid,
            dataset_id=did,
            study_session_id=sid,
            version=1,
            task_type="classification",
            target_column="species",
            primary_metric="accuracy",
            evaluation_method="cross_validation",
            confirmed=confirmed,
            candidate_model_ids=["baseline", "interpretable_tree"],
        )
    )
    await session.commit()
    return sid, did, pid


async def test_create_run_is_queued(db_session):
    sid, did, pid = await _seed_plan(db_session)
    run, created = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    assert created is True
    assert run.status == "queued"
    assert run.claimed_at is None


async def _run_welcomes(db_session, sid: str) -> list[ChatMessage]:
    """The Stage 4 (Run) welcome rows seeded for a session, oldest-first."""
    result = await db_session.execute(
        select(ChatMessage)
        .where(
            ChatMessage.study_session_id == sid,
            ChatMessage.kind == "welcome",
            ChatMessage.stage == "run",
        )
        .order_by(ChatMessage.created_at)
    )
    return list(result.scalars())


async def test_create_run_seeds_run_welcome(db_session):
    """Creating a run persists exactly one Stage 4 welcome into the thread, so it
    survives refresh and re-hydrates on /run — like the Upload/Domain welcomes."""
    sid, did, pid = await _seed_plan(db_session)
    await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    welcomes = await _run_welcomes(db_session, sid)
    assert len(welcomes) == 1
    welcome = welcomes[0]
    assert welcome.role == "assistant"
    assert welcome.kind == "welcome"
    assert welcome.stage == "run"
    assert welcome.agent_role == "run_welcome"
    assert welcome.content == svc.RUN_WELCOME_TEXT


async def test_second_run_does_not_duplicate_run_welcome(db_session):
    """A later run for the same session reuses the single seeded welcome — the partial
    unique index makes the repeat insert a no-op."""
    sid, did, pid = await _seed_plan(db_session)
    await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    assert len(await _run_welcomes(db_session, sid)) == 1


async def test_idempotency_key_returns_same_run(db_session):
    sid, did, pid = await _seed_plan(db_session)
    first, c1 = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did,
        study_session_id=sid, idempotency_key="k1",
    )
    second, c2 = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did,
        study_session_id=sid, idempotency_key="k1",
    )
    assert c1 is True and c2 is False
    assert first.id == second.id
    # Exactly one row exists.
    count = await db_session.scalar(text("SELECT count(*) FROM model_runs"))
    assert count == 1


async def test_claim_marks_run_claimed_and_validating(db_session):
    sid, did, pid = await _seed_plan(db_session)
    await svc.create_run(db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid)

    claimed = await svc.claim_next_run(db_session)
    assert claimed is not None
    assert claimed.claimed_at is not None
    assert claimed.status == "validating"
    # Queue is now empty for a second claim.
    assert await svc.claim_next_run(db_session) is None


async def test_skip_locked_prevents_double_claim(db_session, engine):
    """Two concurrent transactions must not claim the same queued run."""
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    sid, did, pid = await _seed_plan(db_session)
    await svc.create_run(db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid)

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    # Open a transaction in session A that locks the queued row but does NOT commit yet.
    async with factory() as sa, factory() as sb:
        run_a = await sa.scalar(
            ModelRun.__table__.select()
            .where(ModelRun.status == "queued", ModelRun.claimed_at.is_(None))
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        assert run_a is not None
        # While A holds the lock, B must skip the locked row and find nothing.
        run_b = await svc.claim_next_run(sb)
        assert run_b is None
        await sa.rollback()


async def test_reclaim_stale_run_requeues_it(db_session):
    sid, did, pid = await _seed_plan(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    claimed = await svc.claim_next_run(db_session)
    assert claimed is not None

    # Simulate a dead worker: push heartbeat well past the timeout.
    stale = timedelta(seconds=settings.worker_run_timeout_seconds + 60)
    await db_session.execute(
        update(ModelRun)
        .where(ModelRun.id == claimed.id)
        .values(heartbeat_at=text(f"now() - interval '{int(stale.total_seconds())} seconds'"))
    )
    await db_session.commit()

    reclaimed = await svc.reclaim_stale_runs(db_session)
    assert reclaimed == 1
    # reclaim_stale_runs is a Core bulk UPDATE (bypasses the identity map), so refresh
    # the cached ORM object before re-reading.
    await db_session.refresh(claimed)
    assert claimed.status == "queued"
    assert claimed.claimed_at is None


async def test_reclaim_ignores_fresh_and_terminal_runs(db_session):
    sid, did, pid = await _seed_plan(db_session)
    await svc.create_run(db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid)
    claimed = await svc.claim_next_run(db_session)  # fresh heartbeat
    assert claimed is not None
    # A freshly-claimed run is not reclaimed.
    assert await svc.reclaim_stale_runs(db_session) == 0


async def test_request_cancel_sets_cancelled(db_session):
    sid, did, pid = await _seed_plan(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    updated = await svc.request_cancel(db_session, run.id)
    assert updated is not None and updated.status == "cancelled"
    assert await svc.is_cancelled(db_session, run.id) is True


async def _seed_completed_run(db_session, *, task_type: str = "classification") -> tuple[str, str]:
    """Seed a plan + a completed run with one candidate; return (run_id, candidate_id)."""
    from app.models.model_run import CandidateResult as CandidateResultRow
    from app.models.model_run import ModelReport as ModelReportRow

    sid, did, pid = await _seed_plan(db_session)
    if task_type == "regression":
        await db_session.execute(
            update(ExperimentPlanRow).where(ExperimentPlanRow.id == pid).values(task_type="regression")
        )
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    report = ModelReportRow(
        id=ids.new_model_report_id(),
        model_run_id=run.id,
        selected_model_id="ensemble",
        selected_model_label="Random forest",
        primary_metric_name="accuracy",
        primary_metric_value=0.88,
        baseline_metric_value=0.6,
        confusion_matrix=[[50, 5], [4, 41]],
        class_distribution={"no": 55, "yes": 45},
        limitations=[],
        warnings=[],
    )
    db_session.add(report)
    candidate = CandidateResultRow(
        id=ids.new_candidate_result_id(),
        model_run_id=run.id,
        model_id="ensemble",
        model_label="Random forest",
        weka_class="weka.classifiers.trees.RandomForest",
        primary_metric_value=0.88,
        raw_evaluation={"confusionMatrix": [[50, 5], [4, 41]], "classLabels": ["no", "yes"]},
        is_selected=True,
        is_baseline=False,
        failed=False,
    )
    db_session.add(candidate)
    run.status = "completed"
    run.model_report_id = report.id
    await db_session.commit()
    return run.id, candidate.id


async def test_get_or_build_model_card_returns_none_for_incomplete_run(db_session):
    sid, did, pid = await _seed_plan(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    assert await svc.get_or_build_model_card(db_session, run=run, candidate_id="nope") is None


async def test_get_or_build_model_card_returns_none_for_unknown_candidate(db_session):
    run_id, _candidate_id = await _seed_completed_run(db_session)
    run = await db_session.get(ModelRun, run_id)
    assert await svc.get_or_build_model_card(db_session, run=run, candidate_id="not_a_row") is None


def _fake_model_card():
    from glamli_contracts import ModelCard, ModelCardAnswer, ModelCardVerdict

    answer = ModelCardAnswer(answer="ok", grounded_in=["fact"], computed=True)
    narrated = ModelCardAnswer(answer="ok", grounded_in=["fact"], computed=False)
    return ModelCard(
        verdict=ModelCardVerdict(status="recommended", headline="ok", explanation="ok ok ok."),
        baseline=answer, metric_fit=answer, generalization=answer, errors=answer,
        leakage=narrated, features=narrated, usefulness=narrated, documentation=narrated,
    )


async def test_get_or_build_model_card_builds_and_caches(db_session, monkeypatch):
    from app.services import model_card_service

    calls = {"n": 0}

    async def _fake_build(_session, **_kw):
        calls["n"] += 1
        return _fake_model_card()

    monkeypatch.setattr(model_card_service, "build_model_card", _fake_build)

    run_id, candidate_id = await _seed_completed_run(db_session)
    run = await db_session.get(ModelRun, run_id)

    first = await svc.get_or_build_model_card(db_session, run=run, candidate_id=candidate_id)
    assert first is not None
    assert calls["n"] == 1

    # A second call reads the cached row — no second LLM-service invocation.
    second = await svc.get_or_build_model_card(db_session, run=run, candidate_id=candidate_id)
    assert second is not None
    assert calls["n"] == 1
    assert second == first


async def test_get_or_build_model_card_rebuilds_a_stale_pre_redesign_cache(db_session, monkeypatch):
    """A cached blob from before the verdict/minority-recall redesign (no "verdict"
    key) must be treated as stale and rebuilt, not returned as-is (it can no longer
    validate against the current ModelCard contract)."""
    from app.models.model_run import CandidateResult as CandidateResultRow
    from app.services import model_card_service

    calls = {"n": 0}

    async def _fake_build(_session, **_kw):
        calls["n"] += 1
        return _fake_model_card()

    monkeypatch.setattr(model_card_service, "build_model_card", _fake_build)

    run_id, candidate_id = await _seed_completed_run(db_session)
    # Simulate a pre-redesign cached blob (old shape: no "verdict" key).
    candidate = await db_session.get(CandidateResultRow, candidate_id)
    candidate.model_card = {
        "baseline": {"answer": "old", "grounded_in": [], "computed": True},
        "metric_fit": {"answer": "old", "grounded_in": [], "computed": True},
        "generalization": {"answer": "old", "grounded_in": [], "computed": True},
        "errors": {"answer": "old", "grounded_in": [], "computed": True},
        "leakage": {"answer": "old", "grounded_in": [], "computed": False},
        "features": {"answer": "old", "grounded_in": [], "computed": False},
        "usefulness": {"answer": "old", "grounded_in": [], "computed": False},
        "documentation": {"answer": "old", "grounded_in": [], "computed": False},
    }
    await db_session.commit()

    run = await db_session.get(ModelRun, run_id)
    card = await svc.get_or_build_model_card(db_session, run=run, candidate_id=candidate_id)
    assert card is not None
    assert card.verdict.status == "recommended"  # from the fresh (fake) rebuild
    assert calls["n"] == 1


async def test_has_completed_run_only_true_after_completion(db_session):
    sid, did, pid = await _seed_plan(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    assert (
        await svc.has_completed_run(db_session, study_session_id=sid, dataset_id=did)
        is False
    )
    # Mark completed with a report id.
    from app.models.model_run import ModelReport as ModelReportRow

    report = ModelReportRow(
        id=ids.new_model_report_id(),
        model_run_id=run.id,
        selected_model_id="baseline",
        selected_model_label="Baseline",
        primary_metric_name="accuracy",
        primary_metric_value=0.6,
        baseline_metric_value=0.6,
    )
    db_session.add(report)
    run.status = "completed"
    run.model_report_id = report.id
    await db_session.commit()
    assert (
        await svc.has_completed_run(db_session, study_session_id=sid, dataset_id=did)
        is True
    )


async def test_latest_run_returns_most_recent_regardless_of_status(db_session):
    """``latest_run`` follows the participant's eye; ``latest_completed_run_id`` follows
    the last good result. Asserting both on the same fixture is what pins the divergence:
    after a re-run fails, chat must talk about the failure while Predict stays unlocked
    against the earlier success."""
    sid, did, pid = await _seed_plan(db_session)
    from app.models.model_run import ModelReport as ModelReportRow

    older, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    report = ModelReportRow(
        id=ids.new_model_report_id(),
        model_run_id=older.id,
        selected_model_id="baseline",
        selected_model_label="Baseline",
        primary_metric_name="accuracy",
        primary_metric_value=0.6,
        baseline_metric_value=0.6,
    )
    db_session.add(report)
    older.status = "completed"
    older.model_report_id = report.id
    await db_session.commit()

    newer, _ = await svc.create_run(
        db_session,
        experiment_plan_id=pid,
        dataset_id=did,
        study_session_id=sid,
        idempotency_key="second-attempt",
    )
    newer.status = "failed"
    newer.error_code = "NO_MODEL"
    # Explicit timestamps: created_at is server_default=func.now(), and two inserts this
    # close together can land on the same value, which would make the ordering assertion
    # below flaky rather than wrong.
    older.created_at = newer.created_at - timedelta(minutes=5)
    await db_session.commit()

    found = await svc.latest_run(db_session, study_session_id=sid, dataset_id=did)
    assert found is not None
    assert found.id == newer.id
    assert found.status == "failed"
    assert found.error_code == "NO_MODEL"

    # The completed-only helper still points at the earlier successful run.
    assert (
        await svc.latest_completed_run_id(db_session, study_session_id=sid, dataset_id=did)
        == older.id
    )


async def test_latest_run_is_scoped_to_session_and_dataset(db_session):
    sid, did, pid = await _seed_plan(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    other_sid, other_did, _ = await _seed_plan(db_session)

    assert (
        await svc.latest_run(db_session, study_session_id=sid, dataset_id=did)
    ).id == run.id
    assert await svc.latest_run(
        db_session, study_session_id=other_sid, dataset_id=other_did
    ) is None
    # Right session, wrong dataset — and the reverse.
    assert await svc.latest_run(
        db_session, study_session_id=sid, dataset_id=other_did
    ) is None
    assert await svc.latest_run(
        db_session, study_session_id=other_sid, dataset_id=did
    ) is None


async def test_latest_run_none_when_no_runs(db_session):
    sid, did, _pid = await _seed_plan(db_session)
    assert await svc.latest_run(db_session, study_session_id=sid, dataset_id=did) is None
