"""Model-run API tests (plan 09, master §8 Stage 4, §13).

Cover the HTTP surface: create (queued + idempotent + confirmed-plan gate), read,
cancel, the SSE stream, and the run→predict workflow gate unlocking once a run
completes. Seeding uses ``db_session`` (same test DB the client sees); training is
driven by the worker with a faked WEKA so no live weka-mcp is needed.
"""

from __future__ import annotations

import pytest
from helpers import sign_up

from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.study import StudySession
from app.services import model_run_service as svc
from app.services import weka_mcp

pytestmark = pytest.mark.asyncio

ZERO_R = "weka.classifiers.rules.ZeroR"


@pytest.fixture(autouse=True)
def _worker_session_on_test_db(engine, monkeypatch):
    """Point the module-level ``SessionLocal`` factories at the test DB.

    ``worker.process_run`` and the SSE endpoint (``api.model_runs._event_stream``) open
    their own sessions bound to ``settings.database_url`` — not the conftest test DB.
    Rebind both to the test engine so they see the fixtures' data.
    """
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app import worker
    from app.api import model_runs

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    monkeypatch.setattr(worker, "SessionLocal", factory)
    monkeypatch.setattr(model_runs, "SessionLocal", factory)


async def _seed(session, client, *, confirmed=True):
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
            original_filename="iris.csv", status="ready",
            attributes=[
                {"name": "sepal_len", "type": "numeric"},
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
            confirmed=confirmed, candidate_model_ids=["baseline", "interpretable_tree"],
        )
    )
    await session.commit()
    return sid, did, pid


def _fake_weka(monkeypatch):
    model_to_class: dict[str, str] = {}

    async def fake(name, args):
        if name == "weka_train":
            model_to_class[args["modelName"]] = args["algorithm"]
            return {}
        if name == "weka_evaluate":
            acc = 0.6 if model_to_class[args["model"]] == ZERO_R else 0.9
            return {"accuracy": acc, "confusionMatrix": [[1, 0], [0, 1]], "classLabels": ["a", "b"]}
        if name == "weka_dataset_rows":
            return {
                "attribute": args["attribute"],
                "classAttribute": "species",
                "matched": 2,
                "sampled": 2,
                "rows": [
                    {"sepal_len": 5.1, "species": "a"},
                    {"sepal_len": 6.2, "species": "b"},
                ],
            }
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake)


async def test_create_run_returns_queued(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    resp = await client.post(
        "/api/model-runs",
        json={"experimentPlanId": pid, "studySessionId": sid},
    )
    assert resp.status_code == 201
    body = resp.json()
    assert body["status"] == "queued"
    assert body["datasetId"] == did


async def test_create_run_seeds_run_welcome_into_transcript(client, db_session):
    """Creating a run persists the Stage 4 welcome, so GET /api/chat-messages returns it
    and the /run panel re-hydrates it after a refresh (like the Upload/Domain welcomes)."""
    sid, did, pid = await _seed(db_session, client)
    await client.post(
        "/api/model-runs",
        json={"experimentPlanId": pid, "studySessionId": sid},
    )

    history = (await client.get(f"/api/chat-messages?studySessionId={sid}")).json()
    run_welcomes = [
        m
        for m in history["messages"]
        if m["stage"] == "run" and m["content"] == svc.RUN_WELCOME_TEXT
    ]
    assert len(run_welcomes) == 1
    assert run_welcomes[0]["role"] == "assistant"


async def test_create_run_rejects_unconfirmed_plan(client, db_session):
    sid, did, pid = await _seed(db_session, client, confirmed=False)
    resp = await client.post(
        "/api/model-runs",
        json={"experimentPlanId": pid, "studySessionId": sid},
    )
    assert resp.status_code == 409


async def test_create_run_is_idempotent(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    payload = {"experimentPlanId": pid, "studySessionId": sid, "idempotencyKey": "k1"}
    first = (await client.post("/api/model-runs", json=payload)).json()
    second = (await client.post("/api/model-runs", json=payload)).json()
    assert first["id"] == second["id"]


async def test_get_run_404_for_unknown(client):
    await sign_up(client)  # signed in — an unknown id must 404, not 401
    resp = await client.get("/api/model-runs/modelrun_does_not_exist")
    assert resp.status_code == 404


async def test_cancel_marks_cancelled(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    run = (await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})).json()
    resp = await client.post(f"/api/model-runs/{run['id']}/cancel")
    assert resp.status_code == 200
    assert resp.json()["status"] == "cancelled"


async def test_completed_run_get_returns_report(client, db_session, monkeypatch):
    from app import worker

    sid, did, pid = await _seed(db_session, client)
    run = (await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})).json()

    _fake_weka(monkeypatch)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    got = (await client.get(f"/api/model-runs/{run['id']}")).json()
    assert got["status"] == "completed"
    assert got["report"] is not None
    assert got["report"]["selectedModelId"] == "interpretable_tree"
    assert len(got["candidates"]) == 2


async def test_sse_emits_terminal_state_then_closes(client, db_session, monkeypatch):
    from app import worker

    sid, did, pid = await _seed(db_session, client)
    run = (await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})).json()

    _fake_weka(monkeypatch)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    # Connect after completion: the stream should emit the completed state and close.
    async with client.stream("GET", f"/api/model-runs/{run['id']}/events") as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        body = ""
        async for chunk in resp.aiter_text():
            body += chunk
            if "completed" in body:
                break
    assert "event: state" in body
    assert '"status": "completed"' in body

    # The SSE frame MUST match the GET wire contract: camelCase, not the raw snake_case
    # to_response dict (a snake_case report gives the frontend undefined numeric fields
    # → RunStage `.toFixed` crash on completion). Parse the state frame and assert.
    import json as _json

    data_line = next(
        line[len("data: ") :]
        for line in body.splitlines()
        if line.startswith("data: ") and '"completed"' in line
    )
    frame = _json.loads(data_line)
    assert "primary_metric_value" not in _json.dumps(frame)  # no snake_case anywhere
    assert frame["report"]["primaryMetricValue"] == pytest.approx(0.9)  # J48 winner
    assert isinstance(frame["report"]["baselineMetricValue"], int | float)
    assert frame["candidates"][0]["primaryMetricValue"] is not None


async def test_workflow_gate_unlocks_predict_after_completion(client, db_session, monkeypatch):
    from app import worker

    sid, _did, pid = await _seed(db_session, client)
    # Move the session to the run stage so run→predict is the forward edge.
    session_row = await db_session.get(StudySession, sid)
    assert session_row is not None
    session_row.current_stage = "run"
    await db_session.commit()

    # Before any completed run, predict is blocked.
    wf = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "predict" not in wf["allowedTransitions"]
    assert "predict" in wf["blocked"]
    # The dataset and confirmed plan already resolve; no run has finished yet.
    assert wf["datasetId"] == _did
    assert wf["experimentPlanId"] == pid
    assert wf["modelRunId"] is None

    # Run to completion.
    started = await client.post(
        "/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid}
    )
    run_id = started.json()["id"]
    _fake_weka(monkeypatch)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    wf2 = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "predict" in wf2["allowedTransitions"]
    # The finished run's id is now discoverable, so a client that lost its local
    # state can re-read the run instead of POSTing a new one to rediscover it.
    assert wf2["modelRunId"] == run_id


async def _fail_run(db_session, run_id):
    """Directly mark a run failed (NO_MODEL) so retry tests don't need a full worker run."""
    run = await svc.get_run(db_session, run_id)
    await svc.fail_run(
        db_session, run, error_code="NO_MODEL", error_message="no candidate model"
    )


async def test_retry_creates_exactly_one_new_run(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    await _fail_run(db_session, run["id"])

    first = await client.post(f"/api/model-runs/{run['id']}/retry")
    assert first.status_code == 201
    new_run = first.json()
    assert new_run["id"] != run["id"]
    assert new_run["status"] == "queued"

    # A duplicate retry (double-click / refresh) returns the SAME new run, not a third.
    second = await client.post(f"/api/model-runs/{run['id']}/retry")
    assert second.status_code == 201
    assert second.json()["id"] == new_run["id"]

    # Exactly two ModelRun rows exist for the session: the failed original + one retry.
    from sqlalchemy import func, select

    from app.models.model_run import ModelRun

    total = await db_session.scalar(
        select(func.count()).select_from(ModelRun).where(ModelRun.study_session_id == sid)
    )
    assert total == 2


async def test_retry_rejects_non_failed_run(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    # The run is queued, not failed → 409.
    resp = await client.post(f"/api/model-runs/{run['id']}/retry")
    assert resp.status_code == 409


async def test_retry_of_a_failed_retry_chains(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    await _fail_run(db_session, run["id"])

    retry1 = (await client.post(f"/api/model-runs/{run['id']}/retry")).json()
    await _fail_run(db_session, retry1["id"])

    # Retrying the (now failed) retry yields a third, distinct run — retries chain.
    retry2 = (await client.post(f"/api/model-runs/{retry1['id']}/retry")).json()
    assert retry2["id"] not in (run["id"], retry1["id"])


async def test_failed_run_response_includes_candidate_errors(client, db_session, monkeypatch):
    from app import worker

    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()

    # An outage fails every train → NO_MODEL, and candidate rows are persisted with errors.
    async def unreachable(name, args):
        raise weka_mcp.WekaMcpError("weka-mcp unreachable", tool=name)

    monkeypatch.setattr(weka_mcp, "call_tool", unreachable)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    got = (await client.get(f"/api/model-runs/{run['id']}")).json()
    assert got["status"] == "failed"
    assert got["candidates"], "failed run should surface candidate rows"
    assert all(c["failed"] and c["error"] for c in got["candidates"])


def _fake_model_card_result():
    from glamli_contracts import ModelCard, ModelCardAnswer, ModelCardVerdict

    computed = ModelCardAnswer(answer="ok", grounded_in=["fact"], computed=True)
    narrated = ModelCardAnswer(answer="ok", grounded_in=["fact"], computed=False)
    return ModelCard(
        verdict=ModelCardVerdict(status="recommended", headline="ok", explanation="ok ok ok."),
        baseline=computed, metric_fit=computed, generalization=computed, errors=computed,
        leakage=narrated, features=narrated, usefulness=narrated, documentation=narrated,
    )


async def test_model_card_route_returns_200_for_a_completed_runs_candidate(
    client, db_session, monkeypatch
):
    from app import worker
    from app.services import model_card_service

    call_count = {"n": 0}

    async def _fake_build(_session, **_kw):
        call_count["n"] += 1
        return _fake_model_card_result()

    # Patch before process_run: the worker now pre-builds every candidate's card
    # right after the run completes, so the mock must be in place for that step too.
    monkeypatch.setattr(model_card_service, "build_model_card", _fake_build)

    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    _fake_weka(monkeypatch)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    got = (await client.get(f"/api/model-runs/{run['id']}")).json()
    candidate_id = got["candidates"][0]["id"]
    assert candidate_id  # the wire id field must be populated
    # The worker's pre-build already generated a card per candidate.
    assert call_count["n"] == len(got["candidates"])
    calls_after_worker = call_count["n"]

    resp = await client.get(f"/api/model-runs/{run['id']}/candidates/{candidate_id}/model-card")
    assert resp.status_code == 200
    body = resp.json()
    assert body["baseline"]["answer"] == "ok"
    assert body["metricFit"]["answer"] == "ok"
    # The route serves the pre-built card from cache — no new build call.
    assert call_count["n"] == calls_after_worker


async def test_worker_prebuilds_a_card_for_every_non_failed_candidate(
    client, db_session, monkeypatch
):
    """The instant-open UX this feature is for: by the time the run is visible as
    completed, every non-failed candidate already has a cached card — the route is
    a pure cache read, never a live LLM call on first click."""
    from app import worker
    from app.services import model_card_service

    async def _fake_build(_session, **_kw):
        return _fake_model_card_result()

    monkeypatch.setattr(model_card_service, "build_model_card", _fake_build)

    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    _fake_weka(monkeypatch)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    from app.models.model_run import CandidateResult as CandidateResultRow

    rows = (
        await db_session.execute(
            CandidateResultRow.__table__.select().where(
                CandidateResultRow.model_run_id == run["id"]
            )
        )
    ).all()
    assert rows, "expected candidate rows to exist"
    assert all(row.model_card is not None for row in rows if not row.failed)


async def test_model_card_route_404_for_unknown_candidate(client, db_session, monkeypatch):
    from app import worker

    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    _fake_weka(monkeypatch)
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)

    resp = await client.get(f"/api/model-runs/{run['id']}/candidates/not_a_real_id/model-card")
    assert resp.status_code == 404


async def test_model_card_route_404_for_non_completed_run(client, db_session):
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    resp = await client.get(f"/api/model-runs/{run['id']}/candidates/anything/model-card")
    assert resp.status_code == 404


async def test_attention_rows_numeric_predicate(client, db_session, monkeypatch):
    # §05 example-rows modal: a numeric bin predicate returns the sampled matching rows,
    # with the outcome column named so the frontend can chip it.
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    _fake_weka(monkeypatch)

    resp = await client.get(
        f"/api/model-runs/{run['id']}/attention-rows",
        params={"attribute": "sepal_len", "lo": 5.0, "hi": 6.0},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["attribute"] == "sepal_len"
    assert body["classAttribute"] == "species"
    assert body["matched"] == 2
    assert len(body["rows"]) == 2


async def test_attention_rows_rejects_both_predicates(client, db_session):
    # Exactly one of the range / value predicates is allowed.
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    resp = await client.get(
        f"/api/model-runs/{run['id']}/attention-rows",
        params={"attribute": "sepal_len", "lo": 5.0, "hi": 6.0, "value": "a"},
    )
    assert resp.status_code == 422


async def test_attention_rows_rejects_unknown_attribute(client, db_session, monkeypatch):
    # An attribute not in the dataset schema is a 422 — never proxied to WEKA.
    sid, did, pid = await _seed(db_session, client)
    run = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    _fake_weka(monkeypatch)
    resp = await client.get(
        f"/api/model-runs/{run['id']}/attention-rows",
        params={"attribute": "not_a_column", "value": "a"},
    )
    assert resp.status_code == 422


async def test_attention_rows_requires_ownership(client, db_session):
    # A signed-in caller asking for a run they don't own gets a 404 (authz seam) — not
    # the WEKA data. (An unauthenticated caller would 401 before ownership is checked.)
    await sign_up(client)
    resp = await client.get(
        "/api/model-runs/modelrun_not_mine/attention-rows",
        params={"attribute": "sepal_len", "value": "a"},
    )
    assert resp.status_code == 404


# ---- featureAttention wire shape (§05) -------------------------------------------
# The stored blob must reach the frontend in camelCase — a snake_case blob renders the
# wrong branch (taskType undefined → regression bars on a classification run). Covered
# per task shape: binary classification, multiclass, regression, the legacy snake-case
# blob of pre-fix runs, and the no-attention path (old runs / clustering, which never
# reaches the executor since plans are classification/regression-only).


def _report_contract_with(attention):
    from glamli_contracts import ModelReport as ModelReportContract

    return ModelReportContract(
        selected_model_id="interpretable_tree",
        selected_model_label="Decision tree",
        primary_metric_name="accuracy",
        primary_metric_value=0.9,
        baseline_metric_value=0.6,
        candidate_results=[],
        confusion_matrix=None,
        class_distribution=None,
        residual_summary=None,
        feature_attention=attention,
        limitations=[],
        warnings=[],
    )


async def _completed_run_report(client, db_session, attention):
    """Seed → create a queued run → complete it with the given attention → GET report."""
    from app.models.model_run import ModelRun

    sid, did, pid = await _seed(db_session, client)
    run_json = (
        await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    ).json()
    run = await db_session.get(ModelRun, run_json["id"])
    await svc.complete_run(
        db_session, run, report=_report_contract_with(attention), candidates=[]
    )
    body = (await client.get(f"/api/model-runs/{run_json['id']}")).json()
    return run_json["id"], body["report"]


def _attention_bins(rates=None, target_mean=None, target_iqr=None):
    from glamli_contracts import AttentionBin

    return [
        AttentionBin(
            label="Over 4 min", kind="numeric", lo=240.0, hi=600.0, count=42,
            rates=rates, target_mean=target_mean, target_iqr=target_iqr,
        )
    ]


async def test_feature_attention_wire_binary_classification(client, db_session):
    from glamli_contracts import FeatureAttention, FeatureAttentionEntry

    # Class labels carry underscores (user data) — they must never be camelized.
    attention = FeatureAttention(
        task_type="classification",
        class_labels=["blue_collar", "white_collar"],
        focus_class="white_collar",
        base_rates={"blue_collar": 0.88, "white_collar": 0.12},
        features=[
            FeatureAttentionEntry(
                attribute="duration", index=3, merit=0.41,
                bins=_attention_bins(rates={"blue_collar": 0.72, "white_collar": 0.28}),
            )
        ],
    )
    _, report = await _completed_run_report(client, db_session, attention)

    fa = report["featureAttention"]
    assert fa["taskType"] == "classification"
    assert fa["classLabels"] == ["blue_collar", "white_collar"]
    assert fa["focusClass"] == "white_collar"
    assert fa["baseRates"] == {"blue_collar": 0.88, "white_collar": 0.12}
    assert fa["features"][0]["merit"] == 0.41
    assert fa["features"][0]["bins"][0]["rates"] == {"blue_collar": 0.72, "white_collar": 0.28}
    # No snake_case stragglers anywhere in the blob.
    assert "task_type" not in fa and "base_rates" not in fa


async def test_feature_attention_wire_multiclass_classification(client, db_session):
    from glamli_contracts import FeatureAttention, FeatureAttentionEntry

    labels = ["setosa", "versicolor", "virginica"]
    rates = {"setosa": 0.5, "versicolor": 0.3, "virginica": 0.2}
    attention = FeatureAttention(
        task_type="classification",
        class_labels=labels,
        focus_class="virginica",
        base_rates={"setosa": 0.34, "versicolor": 0.33, "virginica": 0.33},
        features=[
            FeatureAttentionEntry(
                attribute="petal_len", index=1, merit=0.9,
                bins=_attention_bins(rates=rates),
            )
        ],
    )
    _, report = await _completed_run_report(client, db_session, attention)

    fa = report["featureAttention"]
    assert fa["taskType"] == "classification"
    assert fa["classLabels"] == labels  # all 3 → the frontend shows the class picker
    assert set(fa["baseRates"]) == set(labels)
    assert fa["features"][0]["bins"][0]["rates"] == rates


async def test_feature_attention_wire_regression(client, db_session):
    from glamli_contracts import FeatureAttention, FeatureAttentionEntry

    attention = FeatureAttention(
        task_type="regression",
        target_mean=1480.0,
        features=[
            FeatureAttentionEntry(
                attribute="floor_area", index=0, spread_share=0.38,
                bins=_attention_bins(target_mean=2000.0, target_iqr=[1700.0, 2400.0]),
            )
        ],
    )
    _, report = await _completed_run_report(client, db_session, attention)

    fa = report["featureAttention"]
    assert fa["taskType"] == "regression"
    assert fa["targetMean"] == 1480.0
    assert fa["features"][0]["spreadShare"] == 0.38
    bin0 = fa["features"][0]["bins"][0]
    assert bin0["targetMean"] == 2000.0
    assert bin0["targetIqr"] == [1700.0, 2400.0]


async def test_feature_attention_wire_normalizes_legacy_snake_blob(client, db_session):
    # Runs completed before the camel-alias dump hold snake_case JSONB blobs; the read
    # path must still serve them camelCase (no backfill).
    from sqlalchemy import select

    from app.models.model_run import ModelReport as ModelReportRow

    run_id, _ = await _completed_run_report(client, db_session, None)
    report_row = await db_session.scalar(
        select(ModelReportRow).where(ModelReportRow.model_run_id == run_id)
    )
    report_row.feature_attention = {
        "task_type": "classification",
        "class_labels": ["no", "yes"],
        "focus_class": "yes",
        "base_rates": {"no": 0.88, "yes": 0.12},
        "target_mean": None,
        "features": [
            {
                "attribute": "duration", "index": 3, "merit": 0.41, "spread_share": None,
                "bins": [
                    {
                        "label": "Over 4 min", "kind": "numeric", "lo": 240.0, "hi": 600.0,
                        "value": None, "count": 42, "rates": {"no": 0.72, "yes": 0.28},
                        "target_mean": None, "target_iqr": None,
                    }
                ],
            }
        ],
    }
    await db_session.commit()

    fa = (await client.get(f"/api/model-runs/{run_id}")).json()["report"]["featureAttention"]
    assert fa["taskType"] == "classification"
    assert fa["focusClass"] == "yes"
    assert fa["baseRates"] == {"no": 0.88, "yes": 0.12}
    assert fa["features"][0]["bins"][0]["rates"] == {"no": 0.72, "yes": 0.28}
    assert "task_type" not in fa


async def test_feature_attention_wire_null_when_absent(client, db_session):
    # No attention captured (old run, failed derivation, or a clustering-style task that
    # never produces one) → featureAttention is null and the frontend falls back to the
    # plain FeatureBars.
    _, report = await _completed_run_report(client, db_session, None)
    assert report["featureAttention"] is None
