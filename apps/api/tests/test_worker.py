"""Worker integration tests (plan 09, master §14).

Drive the worker's ``process_run`` / ``run_once`` against the real DB with a
monkeypatched ``weka_mcp.call_tool`` so no live weka-mcp is needed. These cover the
worker → executor → persist path end to end: a claimed run becomes ``completed`` with a
persisted ModelReport + candidate rows, a WEKA outage fails the run cleanly, and a
worker restart reclaims a stranded run.
"""

from __future__ import annotations

import pytest

from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import ModelRun
from app.models.participant import Participant
from app.models.study import StudySession
from app.services import model_run_service as svc
from app.services import weka_mcp

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def _worker_session_on_test_db(engine, monkeypatch):
    """Point the worker's own ``SessionLocal`` at the test DB.

    ``worker.process_run`` / ``run_once`` open their own sessions (they own the claimed
    run), which by default bind to ``settings.database_url`` — not the conftest test DB.
    Rebind the factory the worker imported so its sessions hit the same DB the test
    fixtures wrote to.
    """
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app import worker

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    monkeypatch.setattr(worker, "SessionLocal", factory)


ZERO_R = "weka.classifiers.rules.ZeroR"
J48 = "weka.classifiers.trees.J48"


async def _seed(session):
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
        Dataset(
            id=did, study_session_id=sid, weka_name=f"{sid}_ds",
            original_filename="iris.csv", status="ready",
            # ``species`` (the plan's target) must be present so the executor can resolve
            # its class index; last-position, nominal, matching the classification plan.
            attributes=[
                {"name": "sepal_len", "type": "numeric"},
                {"name": "petal_len", "type": "numeric"},
                {"name": "species", "type": "nominal", "values": ["a", "b"]},
            ],
        )
    )
    await session.flush()
    pid = f"{ids.new_experiment_plan_id()}_v1"
    session.add(
        ExperimentPlanRow(
            id=pid, dataset_id=did, study_session_id=sid, version=1,
            task_type="classification", target_column="species",
            primary_metric="accuracy", evaluation_method="cross_validation",
            confirmed=True, candidate_model_ids=["baseline", "interpretable_tree"],
        )
    )
    await session.commit()
    return sid, did, pid


def _fake_weka(monkeypatch, *, unreachable=False):
    """Patch weka_mcp.call_tool with a deterministic fake (or an outage)."""
    model_to_class: dict[str, str] = {}

    async def fake(name: str, args: dict) -> dict:
        if unreachable:
            raise weka_mcp.WekaMcpError("weka-mcp unreachable", tool=name)
        if name == "weka_train":
            model_to_class[args["modelName"]] = args["algorithm"]
            return {"modelName": args["modelName"]}
        if name == "weka_evaluate":
            cls = model_to_class[args["model"]]
            acc = 0.6 if cls == ZERO_R else 0.9
            return {
                "accuracy": acc,
                "confusionMatrix": [[40, 2], [3, 45]],
                "classLabels": ["a", "b"],
            }
        if name.startswith("weka_diag_"):
            return {"ok": True}
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake)


async def test_process_run_completes_and_persists_report(db_session, monkeypatch):
    from app import worker

    sid, did, pid = await _seed(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    _fake_weka(monkeypatch)

    # claim_next_run + process_run is what run_once does; call process_run directly on
    # the claimed run.
    claimed = await svc.claim_next_run(db_session)
    assert claimed is not None
    await worker.process_run(claimed)

    # Re-read from a clean session (process_run used its own).
    await db_session.refresh(run)
    assert run.status == "completed"
    assert run.model_report_id is not None

    report = await svc.get_report(db_session, run.id)
    assert report is not None
    # J48 (0.9) beats ZeroR baseline (0.6).
    assert report.selected_model_id == "interpretable_tree"
    assert report.baseline_metric_value == 0.6
    assert report.confusion_matrix == [[40, 2], [3, 45]]

    candidates = await svc.get_candidates(db_session, run.id)
    assert {c.model_id for c in candidates} == {"baseline", "interpretable_tree"}
    assert any(c.is_selected for c in candidates)
    assert any(c.is_baseline for c in candidates)

    # The Predict gate now unlocks.
    assert await svc.has_completed_run(db_session, study_session_id=sid, dataset_id=did)


async def test_process_run_fails_cleanly_when_weka_unreachable(db_session, monkeypatch):
    from app import worker

    sid, did, pid = await _seed(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    _fake_weka(monkeypatch, unreachable=True)

    claimed = await svc.claim_next_run(db_session)
    assert claimed is not None
    await worker.process_run(claimed)

    await db_session.refresh(run)
    assert run.status == "failed"
    # Every model failed to train → NO_MODEL (a clean, coded failure, not a crash).
    assert run.error_code == "NO_MODEL"
    assert not await svc.has_completed_run(
        db_session, study_session_id=sid, dataset_id=did
    )


async def test_worker_persists_candidate_rows_on_no_model_failure(db_session, monkeypatch):
    # A NO_MODEL failure must still write one candidate_results row per model, each marked
    # failed with a reason, so the Run page can explain WHY the run failed.
    from app import worker

    sid, did, pid = await _seed(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    _fake_weka(monkeypatch, unreachable=True)

    claimed = await svc.claim_next_run(db_session)
    assert claimed is not None
    await worker.process_run(claimed)

    await db_session.refresh(run)
    assert run.status == "failed" and run.error_code == "NO_MODEL"

    candidates = await svc.get_candidates(db_session, run.id)
    # baseline + interpretable_tree, exactly once each, all failed with an error message.
    assert {c.model_id for c in candidates} == {"baseline", "interpretable_tree"}
    assert candidates and all(c.failed and c.error for c in candidates)


async def test_run_once_reclaims_then_processes(db_session, monkeypatch):
    """A stranded (claimed, stale) run is reclaimed and then completed on the next loop."""
    from sqlalchemy import text, update

    from app import worker
    from app.config import settings

    sid, did, pid = await _seed(db_session)
    run, _ = await svc.create_run(
        db_session, experiment_plan_id=pid, dataset_id=did, study_session_id=sid
    )
    # Strand it: claimed but heartbeat far in the past (previous worker died).
    claimed = await svc.claim_next_run(db_session)
    assert claimed is not None
    stale = settings.worker_run_timeout_seconds + 60
    await db_session.execute(
        update(ModelRun)
        .where(ModelRun.id == claimed.id)
        .values(heartbeat_at=text(f"now() - interval '{stale} seconds'"))
    )
    await db_session.commit()

    _fake_weka(monkeypatch)
    # run_once reclaims the stale run (→queued), then claims + processes it.
    worked = await worker.run_once()
    assert worked is True

    await db_session.refresh(run)
    assert run.status == "completed"
