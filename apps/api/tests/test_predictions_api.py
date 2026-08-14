"""Prediction + confidence-probe + Results Explainer tests (plan 10, master §8 Stage 5).

Exercises the full Predict surface end-to-end on the test DB: a run is driven to
completion with a faked WEKA (so a real selected model + report exist), then
``POST /api/predictions`` scores a case against a faked ``weka_predict``. The Results
Explainer LLM is mocked (no live model); WEKA is monkeypatched at ``weka_mcp.call_tool``.
Covers nominal vs numeric mapping, the distribution→confidence measure, the unknown-field
and missing-model failures, the explanation attachment + unsupported-claim guard, and that
recording a confidence probe persists but no longer gates Predict→Complete (confidence is
measured outside the app; only the not-yet-built satisfaction slice gates completion).
"""

from __future__ import annotations

import pytest
from glamli_contracts import UserExplanation
from helpers import sign_up

from app.core import ids
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.study import StudySession
from app.services import model_run_service as svc
from app.services import results_explainer_service, weka_mcp

pytestmark = pytest.mark.asyncio

ZERO_R = "weka.classifiers.rules.ZeroR"


@pytest.fixture(autouse=True)
def _worker_session_on_test_db(engine, monkeypatch):
    """Point every module-level SessionLocal at the test DB (see model-runs test).

    Two modules open their own sessions rather than taking the request-scoped one:
    ``worker`` (it runs outside a request entirely) and ``api.predictions`` (its background
    explanation task runs *after* the response, by which point the request session is
    closed). Both must be redirected or they would write to the real database."""
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app import worker
    from app.api import predictions as predictions_api

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    monkeypatch.setattr(worker, "SessionLocal", factory)
    monkeypatch.setattr(predictions_api, "SessionLocal", factory)


async def _seed(
    session,
    client,
    *,
    attributes=None,
    task_type="classification",
    target_column="species",
    primary_metric="accuracy",
):
    # The signed-up user owns everything seeded below (participant_code = user id).
    # ``task_type``/``target_column`` must agree with ``attributes`` (the executor now
    # resolves the target's class index and rejects a mismatch) — override all three
    # together for a regression case.
    pcode = (await sign_up(client))["id"]
    sid = ids.new_session_id()
    session.add(
        StudySession(
            id=sid, participant_code=pcode, condition="GLAMLI",
            application_version="t", prompt_version="t", current_stage="predict",
        )
    )
    await session.flush()
    did = ids.new_dataset_id()
    session.add(
        Dataset(
            id=did, study_session_id=sid, weka_name=f"{sid}_ds",
            original_filename="iris.csv", status="ready",
            attributes=attributes
            or [
                {"name": "petal_width", "type": "numeric"},
                {"name": "petal_length", "type": "numeric"},
                {"name": "species", "type": "nominal", "values": ["a", "b"]},
            ],
        )
    )
    await session.flush()
    pid = f"{ids.new_experiment_plan_id()}_v1"
    session.add(
        ExperimentPlanRow(
            id=pid, dataset_id=did, study_session_id=sid, version=1,
            task_type=task_type, target_column=target_column,
            primary_metric=primary_metric, evaluation_method="cross_validation",
            confirmed=True, candidate_model_ids=["baseline", "interpretable_tree"],
        )
    )
    await session.commit()
    return sid, did, pid


def _fake_train_eval(monkeypatch, *, predict_entry=None, histogram=None, flip_entry=None):
    """Fake WEKA: train/evaluate for the run, and weka_predict for the prediction.

    ``histogram`` supplies ``weka_histogram`` bins so the executor can derive a real
    ``feature_attention`` — without it the catch-all below returns ``{}`` and attention
    is None, which is the right default for the tests that don't care but would silently
    skip all signal/flip coverage.

    ``weka_predict`` returns one entry **per submitted instance**, matching the real
    service. A probe is identified by CONTENT: the service scores the participant's row
    first and remembers it, so any later instance that differs from it is a perturbation.
    Neither batch size nor call order can tell them apart reliably — a run with a single
    flip candidate sends a one-instance probe, and a run with no attention sends no probe
    at all. ``flip_entry`` is what each perturbed row scores as (default: the same as the
    original, i.e. nothing flips)."""
    model_to_class: dict[str, str] = {}
    # The rows already scored as-submitted; anything not among them is a perturbation.
    scored_rows: list[dict] = []

    async def fake(name, args):
        if name == "weka_train":
            model_to_class[args["modelName"]] = args["algorithm"]
            return {}
        if name == "weka_evaluate":
            acc = 0.6 if model_to_class[args["model"]] == ZERO_R else 0.9
            # Carry both nominal and numeric metric fields so the fake serves either a
            # classification (accuracy) or regression (rmse) plan without branching.
            return {
                "accuracy": acc,
                "rmse": round(1.0 - acc, 4),
                "mae": round(1.0 - acc, 4),
                "correlationCoefficient": acc,
                "confusionMatrix": [[1, 0], [0, 1]],
                "classLabels": ["a", "b"],
            }
        if name == "weka_histogram":
            return histogram or {}
        if name == "weka_predict":
            instances = args.get("instances") or [{}]
            base = predict_entry or {}
            probe = flip_entry if flip_entry is not None else base
            out = []
            for inst in instances:
                if inst in scored_rows:
                    out.append(base)
                else:
                    # First sighting: the row as submitted. Remember it so the
                    # perturbations derived from it are recognisable as probes.
                    if not scored_rows:
                        scored_rows.append(inst)
                        out.append(base)
                    else:
                        out.append(probe)
            return {"model": args["model"], "predictions": out}
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake)


class _FakeStructured:
    def __init__(self, result):
        self._result = result

    async def ainvoke(self, _messages):
        return self._result


_EXPLANATION = UserExplanation(
    summary="The model predicts species a for this flower.",
    what_went_well=["It beat the baseline."],
    limitations=["It was tested on a small sample."],
    appropriate_use="Use it as a suggestion, not a guarantee.",
    inappropriate_use="Do not treat one prediction as proof.",
    suggested_next_action="Try a few more flowers.",
)


def _patch_explainer(monkeypatch, result=_EXPLANATION):
    monkeypatch.setattr(
        results_explainer_service, "structured_model", lambda schema: _FakeStructured(result)
    )


async def _run_to_completion(
    client, db_session, monkeypatch, sid, pid, predict_entry, *,
    histogram=None, flip_entry=None,
):
    """Create a run and drive it to completed with a faked WEKA; return nothing."""
    from app import worker

    await client.post("/api/model-runs", json={"experimentPlanId": pid, "studySessionId": sid})
    _fake_train_eval(
        monkeypatch, predict_entry=predict_entry, histogram=histogram, flip_entry=flip_entry
    )
    claimed = await svc.claim_next_run(db_session)
    await worker.process_run(claimed)


async def _explanation_for(client, prediction_id, *, attempts=50):
    """Poll the GET the client polls, until the detached explanation task has landed.

    The Explainer is fired with ``asyncio.create_task`` so the POST can return without it
    (that is the whole point of the change), which means it completes a few event-loop
    ticks later. Yield to the loop until it does rather than guessing at a sleep."""
    import asyncio

    for _ in range(attempts):
        body = (await client.get(f"/api/predictions/{prediction_id}")).json()
        if body["explanation"] is not None:
            return body["explanation"]
        await asyncio.sleep(0.02)
    return None


async def _run_id_for(db_session, sid):
    from sqlalchemy import select

    from app.models.model_run import ModelRun

    return await db_session.scalar(
        select(ModelRun.id).where(ModelRun.study_session_id == sid, ModelRun.status == "completed")
    )


# --- happy path: nominal -------------------------------------------------------

async def test_nominal_prediction_maps_distribution_to_confidence(client, db_session, monkeypatch):
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.82, "b": 0.18}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["predictedClass"] == "a"
    assert body["predictedValue"] is None
    assert body["confidence"] == pytest.approx(0.82)  # max of the distribution
    assert body["distribution"] == {"a": 0.82, "b": 0.18}

    # The narrative is NOT in the POST — it is generated off the critical path (the
    # participant must never wait on the LLM to see a result WEKA already computed).
    assert body["explanation"] is None

    # It arrives shortly after, on the same row, via the GET the client polls — and is
    # camelCased on the wire.
    explanation = await _explanation_for(client, body["id"])
    assert explanation is not None, "the detached explanation task never landed"
    assert explanation["summary"].startswith("The model predicts")
    assert explanation["limitations"] == ["It was tested on a small sample."]
    assert "what_went_well" not in explanation  # snake_case never leaks


# --- happy path: numeric -------------------------------------------------------

async def test_numeric_prediction_has_value_and_no_confidence(client, db_session, monkeypatch):
    _patch_explainer(monkeypatch)
    attrs = [
        {"name": "size", "type": "numeric"},
        {"name": "price", "type": "numeric"},
    ]
    sid, did, pid = await _seed(
        db_session, client, attributes=attrs,
        task_type="regression", target_column="price", primary_metric="rmse",
    )
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "42.5"},  # numeric class: no distribution
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"size": 3.0}, "targetColumn": "price",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["predictedValue"] == pytest.approx(42.5)
    assert body["confidence"] is None
    assert body["distribution"] is None


# --- failure: unknown input field (master §18 prediction with bad fields) ------

async def test_unknown_input_field_is_rejected_422(client, db_session, monkeypatch):
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.9, "b": 0.1}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"not_a_real_column": 1}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 422
    assert "not_a_real_column" in resp.json()["detail"]


# --- failure: a recoverable WEKA input error is a 422, not a 502 ----------------

async def test_bad_input_weka_error_is_422_not_502(client, db_session, monkeypatch):
    """A value out of a nominal domain surfaces as a WEKA recoverable error. It must map
    to 422 with the friendly userMessage (not 502) so the client shows it and does NOT
    retry — the regression behind the repeated-502 loop on a second prediction."""
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.9, "b": 0.1}},
    )
    run_id = await _run_id_for(db_session, sid)

    # After the run, swap weka_predict for one that raises a recoverable input error
    # (the enriched §10.5 shape the MCP layer parses for a value-not-in-domain).
    async def fake_predict(name, args):
        if name == "weka_predict":
            raise weka_mcp.WekaMcpError(
                "tool 'weka_predict' failed: value not in domain",
                tool="weka_predict",
                error_code="BAD_REQUEST",
                user_message="One of the values entered was not valid for its field.",
                recoverable=True,
                allowed_recoveries=["ask_user", "retry"],
            )
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake_predict)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"] == "One of the values entered was not valid for its field."


# --- explicit modelId selects a non-selected leaderboard candidate -------------

async def test_explicit_model_id_uses_that_candidate_not_the_selected_one(
    client, db_session, monkeypatch
):
    """The plan's candidates are ["baseline", "interpretable_tree"]; the fake evaluator
    scores baseline 0.6 and interpretable_tree 0.9, so interpretable_tree is selected.
    Requesting modelId="baseline" must still predict — against the baseline model, not
    the selected one — and echo back the model actually used."""
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.7, "b": 0.3}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
            "modelId": "baseline",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["modelId"] == "baseline"


async def test_omitted_model_id_defaults_to_selected_candidate(client, db_session, monkeypatch):
    """Regression guard: leaving modelId out preserves today's behavior (the run's
    selected/best candidate, interpretable_tree here) and echoes it back."""
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.7, "b": 0.3}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["modelId"] == "interpretable_tree"


async def test_unknown_model_id_is_422(client, db_session, monkeypatch):
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.9, "b": 0.1}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
            "modelId": "not_a_real_candidate",
        },
    )
    assert resp.status_code == 422
    assert "no such model" in resp.json()["detail"]


async def test_model_id_of_a_failed_candidate_is_422(client, db_session, monkeypatch):
    """A candidate that failed to train (never got a weka_model_name / marked failed)
    cannot be predicted against — the participant must pick a surviving one."""
    from sqlalchemy import update

    from app.models.model_run import CandidateResult

    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.9, "b": 0.1}},
    )
    run_id = await _run_id_for(db_session, sid)

    # Mark the baseline candidate as failed post-hoc to exercise the guard directly
    # (the fake evaluator never actually fails a candidate).
    await db_session.execute(
        update(CandidateResult)
        .where(CandidateResult.model_run_id == run_id, CandidateResult.model_id == "baseline")
        .values(failed=True)
    )
    await db_session.commit()

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
            "modelId": "baseline",
        },
    )
    assert resp.status_code == 422
    assert "failed to train" in resp.json()["detail"]


# --- signals + flip hints (the Predict page's deterministic evidence) ----------

# A two-class run where 'a' is the 70% majority. petal_width's bins split it sharply:
# the low bin is overwhelmingly 'a', the high bin mostly 'b'.
_ATTENTION = {
    "taskType": "classification",
    "classLabels": ["a", "b"],
    "focusClass": "b",
    "baseRates": {"a": 0.7, "b": 0.3},
    "features": [
        {
            "attribute": "petal_width",
            "index": 0,
            "merit": 0.5,
            "bins": [
                {
                    "label": "0.1–1.0", "kind": "numeric", "lo": 0.1, "hi": 1.0,
                    "count": 700, "rates": {"a": 0.95, "b": 0.05},
                },
                {
                    "label": "1.0–2.5", "kind": "numeric", "lo": 1.0, "hi": 2.5,
                    "count": 300, "rates": {"a": 0.2, "b": 0.8},
                },
            ],
        }
    ],
}


async def _set_attention(db_session, run_id, attention):
    """Write feature_attention onto the completed run's report.

    The executor's own derivation (histogram → bins) is covered in the executor tests;
    what matters here is the prediction path that *consumes* it, so seed it directly
    rather than reconstructing the whole diagnostic chain through the fake."""
    from sqlalchemy import select

    from app.models.model_run import ModelReport

    report = await db_session.scalar(
        select(ModelReport).where(ModelReport.model_run_id == run_id)
    )
    report.feature_attention = attention
    await db_session.commit()


async def test_prediction_carries_signals_grounded_in_the_attention_bins(
    client, db_session, monkeypatch
):
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.95, "b": 0.05}},
    )
    run_id = await _run_id_for(db_session, sid)
    await _set_attention(db_session, run_id, _ATTENTION)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()

    # 0.2 lands in the low bin, which is 95% 'a' against a 70% base rate — a signal
    # toward the answer, reported in the camelCase wire shape.
    assert len(body["signals"]) == 1
    signal = body["signals"][0]
    assert signal["column"] == "petal_width"
    assert signal["direction"] == "toward"
    assert signal["rate"] == pytest.approx(0.95)
    assert signal["baseRate"] == pytest.approx(0.7)
    assert signal["binLabel"] == "0.1–1.0"


async def test_flip_hints_keep_only_perturbations_that_changed_the_label(
    client, db_session, monkeypatch
):
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    # The batched probe scores every perturbation as 'b' — a real flip away from 'a'.
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.95, "b": 0.05}},
        flip_entry={"predictedClass": "b", "distribution": {"a": 0.25, "b": 0.75}},
    )
    run_id = await _run_id_for(db_session, sid)
    await _set_attention(db_session, run_id, _ATTENTION)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2, "petal_length": 1.4}, "targetColumn": "species",
        },
    )
    body = resp.json()
    assert len(body["flipHints"]) == 1
    hint = body["flipHints"][0]
    assert hint["column"] == "petal_width"
    assert hint["fromValue"] == "0.2"
    # The proposal is the midpoint of the bin that least favours 'a' — [1.0, 2.5).
    assert hint["toValue"] == "1.75"
    assert hint["flipsTo"] == "b"
    assert hint["confidence"] == pytest.approx(0.75)


async def test_no_flip_hints_when_the_perturbations_keep_the_same_label(
    client, db_session, monkeypatch
):
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    # flip_entry defaults to the original entry: nothing changes label, so nothing is
    # claimed. A hint is only ever reported when WEKA actually returned a new answer.
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.95, "b": 0.05}},
    )
    run_id = await _run_id_for(db_session, sid)
    await _set_attention(db_session, run_id, _ATTENTION)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2}, "targetColumn": "species",
        },
    )
    body = resp.json()
    assert body["signals"] != []      # signals still derive
    assert body["flipHints"] == []    # but no flip is asserted


async def test_prediction_succeeds_with_empty_evidence_when_the_run_has_no_attention(
    client, db_session, monkeypatch
):
    """A run predating the §05 derivation has feature_attention = None. The prediction
    must still succeed — the evidence panels are an extra, never a precondition."""
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.82, "b": 0.18}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["predictedClass"] == "a"
    assert body["signals"] == []
    assert body["flipHints"] == []


async def test_a_failing_flip_probe_leaves_the_prediction_intact(
    client, db_session, monkeypatch
):
    """The batch is all-or-nothing on the WEKA side, and the extras must never damage a
    prediction the participant already has: a probe failure costs the hints, nothing else."""
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.95, "b": 0.05}},
    )
    run_id = await _run_id_for(db_session, sid)
    await _set_attention(db_session, run_id, _ATTENTION)

    # Re-patch so the single-instance score succeeds but the batched probe blows up.
    async def fake(name, args):
        if name == "weka_predict":
            if len(args.get("instances") or []) > 1:
                raise weka_mcp.WekaMcpError(
                    "off-domain value", tool="weka_predict",
                    error_code="BAD_REQUEST", user_message="bad", recoverable=True,
                )
            return {
                "model": args["model"],
                "predictions": [{"predictedClass": "a", "distribution": {"a": 0.95, "b": 0.05}}],
            }
        return {}

    monkeypatch.setattr(weka_mcp, "call_tool", fake)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["predictedClass"] == "a"      # the prediction stands
    assert body["confidence"] == pytest.approx(0.95)
    assert body["flipHints"] == []            # only the extra was lost


# --- failure: no completed run to predict against ------------------------------

async def test_predict_without_completed_run_is_409(client, db_session, monkeypatch):
    sid, did, pid = await _seed(db_session, client)
    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": "modelrun_missing",
            "inputs": {"petal_width": 0.2}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 409


# --- confidence probe persists but no longer gates Predict→Complete -----------

async def test_confidence_probe_persists_but_no_longer_gates_complete(client, db_session, monkeypatch):
    """Confidence is measured outside the app now (the in-app prompt was removed), so
    recording a probe is no longer required to unlock Complete — that gate only cites
    satisfaction (a later, not-yet-built slice), whether or not a probe was recorded."""
    sid, _did, _pid = await _seed(db_session, client)

    # Complete is already blocked, but only on the satisfaction gate (not built yet).
    wf = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "complete" in wf["blocked"]
    assert "confidence" not in wf["blocked"]["complete"].lower()

    resp = await client.post(
        "/api/confidence-probes",
        json={"studySessionId": sid, "confidenceRating": "Very confident", "actionChoice": "act"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["confidenceRating"] == "Very confident"

    # Recording a probe doesn't change the gate — it never depended on it.
    wf2 = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    complete_reason = wf2["blocked"].get("complete", "")
    assert "confidence" not in complete_reason.lower()


# --- the explanation is OFF the critical path ---------------------------------

async def test_post_returns_before_the_explainer_runs(client, db_session, monkeypatch):
    """The participant must never wait on the LLM to see a prediction WEKA already made.

    This is the load-bearing assertion of the whole change: with an Explainer that BLOCKS
    forever, the POST must still come back — with the verified result and a null
    explanation. If the Explainer ever creeps back onto the request path, this hangs.
    """
    import asyncio

    class _NeverFinishes:
        async def ainvoke(self, _messages):
            await asyncio.Event().wait()  # never returns

    monkeypatch.setattr(
        results_explainer_service, "structured_model", lambda schema: _NeverFinishes()
    )
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.9, "b": 0.1}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await asyncio.wait_for(
        client.post(
            "/api/predictions",
            json={
                "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
                "inputs": {"petal_width": 0.2}, "targetColumn": "species",
            },
        ),
        timeout=10,
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["predictedClass"] == "a"          # the real result is there…
    assert body["confidence"] == pytest.approx(0.9)
    assert body["explanation"] is None            # …and the LLM did not hold it up


async def test_a_failing_explainer_leaves_the_prediction_intact(client, db_session, monkeypatch):
    """A failed narrative must never destroy a prediction the participant already made."""
    class _Raises:
        async def ainvoke(self, _messages):
            raise RuntimeError("azure is having a day")

    monkeypatch.setattr(
        results_explainer_service, "structured_model", lambda schema: _Raises()
    )
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "b", "distribution": {"a": 0.3, "b": 0.7}},
    )
    run_id = await _run_id_for(db_session, sid)

    resp = await client.post(
        "/api/predictions",
        json={
            "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
            "inputs": {"petal_width": 0.2}, "targetColumn": "species",
        },
    )
    assert resp.status_code == 200, resp.text
    prediction_id = resp.json()["id"]

    # Give the (doomed) explanation task every chance to run and blow up.
    assert await _explanation_for(client, prediction_id, attempts=10) is None

    # The prediction survives the Explainer's failure, and stays readable.
    got = await client.get(f"/api/predictions/{prediction_id}")
    assert got.status_code == 200
    assert got.json()["predictedClass"] == "b"
    assert got.json()["explanation"] is None


async def test_another_user_cannot_read_your_prediction(client, db_session, monkeypatch):
    """The new GET is ownership-scoped, and 404s (never 403) so ids stay unenumerable."""
    _patch_explainer(monkeypatch)
    sid, did, pid = await _seed(db_session, client)
    await _run_to_completion(
        client, db_session, monkeypatch, sid, pid,
        predict_entry={"predictedClass": "a", "distribution": {"a": 0.9, "b": 0.1}},
    )
    run_id = await _run_id_for(db_session, sid)
    prediction_id = (
        await client.post(
            "/api/predictions",
            json={
                "studySessionId": sid, "datasetId": did, "modelRunId": run_id,
                "inputs": {"petal_width": 0.2}, "targetColumn": "species",
            },
        )
    ).json()["id"]

    # Sign in as somebody else (this re-points the client's auth cookie).
    await sign_up(client, email="intruder@example.com")
    resp = await client.get(f"/api/predictions/{prediction_id}")
    assert resp.status_code == 404
