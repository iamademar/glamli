"""Experiment Planner service + endpoint tests (master §5.4, plan 08).

The LLM (``structured_model``) is mocked; the live WEKA capability reads are stubbed to
``None`` (grounding is best-effort, so the plan proceeds without them). Cover: the
read-only allowlist, structured-output validity + telemetry, strict plan validation
(bad target / unapproved model id / mismatched metric / bad eval method → 422),
failure handling, the endpoint wiring (200 / 404 / 422), and the confirm → Run-gate flip.
"""

from __future__ import annotations

import pytest
from glamli_contracts import ExperimentPlan, PreprocessingReason
from helpers import start_project_session
from sqlalchemy import func, select

from app.agents.roles import AgentRole, is_allowed
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.services import experiment_plan_service
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE
from app.services.study_service import UPLOAD_WELCOME_TEXT


async def _start(client) -> str:
    return await start_project_session(client)


async def _ready_dataset(db_session, study_session_id: str) -> Dataset:
    ds = Dataset(
        id=ids.new_dataset_id(),
        study_session_id=study_session_id,
        weka_name=f"{study_session_id}_dataset_001",
        original_filename="churn.csv",
        size_bytes=100,
        status="ready",
        num_instances=1000,
        num_attributes=3,
        class_attribute="churned",
        attributes=[
            {"name": "customer_id", "type": "numeric"},
            {"name": "monthly_spend", "type": "numeric"},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ],
        summary=None,
        preview=[],
    )
    db_session.add(ds)
    await db_session.commit()
    await db_session.refresh(ds)
    return ds


async def _confirm_domain(client, sid: str, ds: Dataset) -> None:
    """Persist a confirmed domain spec so the planner has a task type + target."""
    resp = await client.put(
        f"/api/datasets/{ds.id}/domain-specification",
        json={"studySessionId": sid, "taskType": "classification", "targetColumn": "churned"},
    )
    assert resp.status_code == 200


def _plan(**overrides) -> ExperimentPlan:
    base = dict(
        task_type="classification",
        target_column="churned",
        excluded_columns=["customer_id"],
        preprocessing_steps=["impute_missing", "normalize"],
        preprocessing_rationale=[
            {"step": "impute_missing", "reason": "Some rows in 'monthly_spend' are blank."},
            {"step": "normalize", "reason": "'monthly_spend' spans a much wider range than the other inputs."},
        ],
        candidate_model_ids=["baseline", "interpretable_tree", "ensemble"],
        model_presets=[
            {
                "name": "recommended_starter",
                "model_ids": ["baseline", "interpretable_tree", "ensemble"],
                "description": "Checks whether learning happened.",
            },
            {
                "name": "explainability_first",
                "model_ids": ["baseline", "interpretable_tree"],
                "description": "Prioritises readable models.",
            },
            {
                "name": "accuracy_oriented",
                "model_ids": ["baseline", "ensemble"],
                "description": "Tests stronger models.",
            },
        ],
        evaluation_method="cross_validation",
        primary_metric="f1",
        secondary_metrics=["accuracy"],
        rationale="A tree is easy to read; the baseline keeps the result honest.",
        limitations=["The dataset is small, so estimates are noisy."],
        requires_user_confirmation=True,
    )
    base.update(overrides)
    return ExperimentPlan(**base)


class _FakeStructured:
    def __init__(self, plan):
        self._plan = plan
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._plan


def _patch(monkeypatch, plan=None) -> _FakeStructured:
    """Stub the LLM to return a fixed plan and the live capability reads to None."""
    fake = _FakeStructured(plan if plan is not None else _plan())
    monkeypatch.setattr(
        experiment_plan_service,
        "structured_model",
        lambda schema: fake,
    )

    async def _no_tool(*_args, **_kwargs):
        return None

    monkeypatch.setattr(experiment_plan_service.weka_facts, "call_tool", _no_tool)
    return fake


# --- read-only allowlist ------------------------------------------------------

def test_experiment_planner_allowlist_is_read_only():
    # No training/prediction/upload tool is reachable by the planner.
    for tool in ("weka_train", "weka_predict", "weka_upload_dataset", "weka_download_model"):
        assert not is_allowed(AgentRole.EXPERIMENT_PLANNER, tool)
    # The five capability reads it is granted.
    for tool in (
        "weka_list_algorithms",
        "weka_list_filters",
        "weka_filter_metadata",
        "weka_transform_preview",
        "weka_attribute_selection",
    ):
        assert is_allowed(AgentRole.EXPERIMENT_PLANNER, tool)


# --- structured-output validity + telemetry -----------------------------------

@pytest.mark.asyncio
async def test_proposes_valid_plan(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    plan = await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )
    assert plan.task_type == "classification"
    assert plan.candidate_model_ids == ["baseline", "interpretable_tree", "ensemble"]


@pytest.mark.asyncio
async def test_propose_plan_recovers_a_leaked_raw_weka_class_name(client, db_session, monkeypatch) -> None:
    # Regression test for a real bug: the planner prompt shows the LLM both the
    # approved semantic ids AND the live weka_list_algorithms grounding dump (raw
    # classpaths like weka.classifiers.functions.Logistic). The LLM sometimes leaks
    # a raw/lowercased class name fragment (e.g. "logistic") into candidate_model_ids
    # instead of translating it to the semantic id "linear_model" — which used to
    # make save_plan reject the whole plan with "these candidate models are not
    # approved for classification: logistic". propose_plan must recover this
    # automatically rather than surfacing a 422 to the participant.
    _patch(monkeypatch, plan=_plan(candidate_model_ids=["baseline", "logistic", "J48"]))
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    plan = await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )
    assert plan.candidate_model_ids == ["baseline", "linear_model", "interpretable_tree"]

    # And the recovered plan actually saves — this is the real end-to-end guarantee,
    # not just that normalize_id works in isolation.
    row = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=plan,
    )
    assert row.candidate_model_ids == ["baseline", "linear_model", "interpretable_tree"]


@pytest.mark.asyncio
async def test_propose_plan_recovers_leaked_raw_names_inside_presets_too(client, db_session, monkeypatch) -> None:
    from glamli_contracts import ModelPresetOffer

    leaked_plan = _plan(
        candidate_model_ids=["baseline", "interpretable_tree"],
        model_presets=[
            ModelPresetOffer(
                name="recommended_starter",
                model_ids=["baseline", "interpretable_tree"],
                description="x",
            ),
            ModelPresetOffer(
                name="explainability_first",
                model_ids=["baseline", "j48", "NaiveBayes"],
                description="x",
            ),
            ModelPresetOffer(
                name="accuracy_oriented",
                model_ids=["baseline", "RandomForest"],
                description="x",
            ),
        ],
    )
    _patch(monkeypatch, plan=leaked_plan)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    plan = await experiment_plan_service.propose_plan(
        db_session, dataset=ds, study_session_id=sid,
        task_type="classification", target_column="churned",
    )
    presets = {p.name: p.model_ids for p in plan.model_presets}
    assert presets["explainability_first"] == ["baseline", "interpretable_tree", "naive_bayes"]
    assert presets["accuracy_oriented"] == ["baseline", "ensemble"]
    # Recovered presets are valid, so the fallback substitution must NOT have fired.
    assert presets["recommended_starter"] == ["baseline", "interpretable_tree"]


@pytest.mark.asyncio
async def test_writes_telemetry_no_chat_message(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None and run.status == "completed" and run.output_valid is True
    assert run.agent_role == "experiment_planner"

    llm = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert llm is not None and llm.status == "completed"

    # No chat turn beyond the Upload welcome seeded at session start.
    msgs = (
        await db_session.execute(
            select(ChatMessage).where(
                ChatMessage.study_session_id == sid,
                ChatMessage.content != UPLOAD_WELCOME_TEXT,
            )
        )
    ).scalars().all()
    assert msgs == []


# --- dataset familiarity tone --------------------------------------------------

@pytest.mark.asyncio
async def test_uses_default_familiarity_tone_when_unrecorded(
    client, db_session, monkeypatch
) -> None:
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)

    await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )

    tone_message = fake.messages[1][1]
    assert DEFAULT_FAMILIARITY_TONE in tone_message


@pytest.mark.asyncio
@pytest.mark.parametrize("overall_familiarity", ["familiar", "somewhat_familiar", "unfamiliar"])
async def test_uses_the_dataset_familiarity_tone(
    client, db_session, monkeypatch, overall_familiarity
) -> None:
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": overall_familiarity},
    )

    await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


@pytest.mark.asyncio
async def test_invalid_structured_output_marks_run_failed(client, db_session, monkeypatch) -> None:
    class _Boom:
        async def ainvoke(self, _messages):
            raise ValueError("schema mismatch")

    monkeypatch.setattr(experiment_plan_service, "structured_model", lambda schema: _Boom())

    async def _no_tool(*_args, **_kwargs):
        return None

    monkeypatch.setattr(experiment_plan_service.weka_facts, "call_tool", _no_tool)

    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.ExperimentPlanError):
        await experiment_plan_service.propose_plan(
            db_session,
            dataset=ds,
            study_session_id=sid,
            task_type="classification",
            target_column="churned",
        )
    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run.status == "failed" and run.output_valid is False


# --- strict plan validation (save_plan / endpoint) ----------------------------

@pytest.mark.asyncio
async def test_save_rejects_nonexistent_target(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_plan(target_column="ghost"),
        )
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 0


@pytest.mark.asyncio
async def test_save_rejects_unapproved_model(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_plan(candidate_model_ids=["baseline", "deep_net"]),
        )


@pytest.mark.asyncio
async def test_save_rejects_unapproved_preprocessing(client, db_session) -> None:
    # A preprocessing id outside executor.PREPROCESSING_STEPS is rejected at save time
    # (not silently dropped later), for symmetry with the unapproved-model check.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan, match="preprocessing"):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_plan(preprocessing_steps=["impute_missing", "remove_outliers"]),
        )
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 0


@pytest.mark.asyncio
async def test_save_rejects_metric_mismatched_to_task(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    # "accuracy" is a classification metric — invalid for a regression task.
    with pytest.raises(experiment_plan_service.InvalidPlan):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_plan(
                task_type="regression",
                candidate_model_ids=["baseline", "linear_model"],
                primary_metric="accuracy",
                secondary_metrics=[],
            ),
        )


@pytest.mark.asyncio
async def test_save_rejects_bad_evaluation_method(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            # evaluation_method is a Literal on the contract, so bypass it by
            # constructing then overriding via model_copy to hit the server check.
            plan=_plan().model_copy(update={"evaluation_method": "holdout"}),
        )


@pytest.mark.asyncio
async def test_save_plan_rejects_regression_on_nominal_target(client, db_session) -> None:
    # ``churned`` is nominal; a regression task predicts a number, so this can't train.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan, match="numeric"):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_plan(
                task_type="regression",
                target_column="churned",
                candidate_model_ids=["baseline", "linear_model"],
                primary_metric="rmse",
                secondary_metrics=[],
            ),
        )


@pytest.mark.asyncio
async def test_save_plan_rejects_classification_on_numeric_target(client, db_session) -> None:
    # ``monthly_spend`` is numeric; a classification task predicts a category.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan, match="categor"):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_plan(
                task_type="classification",
                target_column="monthly_spend",
                excluded_columns=["customer_id"],
                primary_metric="accuracy",
                secondary_metrics=[],
            ),
        )


@pytest.mark.asyncio
async def test_confirm_rejects_stale_mismatched_plan(client, db_session) -> None:
    # A plan persisted directly with a task-type/target-type mismatch (bypassing
    # save-time validation) must not be confirmable — confirm re-validates.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    pid = f"{ids.new_experiment_plan_id()}_v1"
    db_session.add(
        ExperimentPlanRow(
            id=pid, dataset_id=ds.id, study_session_id=sid, version=1,
            task_type="regression", target_column="churned",  # nominal → mismatch
            primary_metric="rmse", evaluation_method="cross_validation",
            confirmed=False, candidate_model_ids=["baseline", "linear_model"],
        )
    )
    await db_session.commit()

    resp = await client.post(f"/api/experiment-plans/{pid}/confirm")
    assert resp.status_code == 422
    # And it stayed unconfirmed.
    row = await db_session.get(ExperimentPlanRow, pid)
    await db_session.refresh(row)
    assert row.confirmed is False


# --- preprocessing options (live WEKA ∩ runnable) -----------------------------

# A minimal weka_list_filters payload: three of the five runnable filters present.
_FAKE_FILTERS = {
    "filters": {
        "unsupervised.attribute": [
            {"classname": "weka.filters.unsupervised.attribute.ReplaceMissingValues"},
            {"classname": "weka.filters.unsupervised.attribute.Normalize"},
            {"classname": "weka.filters.unsupervised.attribute.NominalToBinary"},
        ],
    },
}


@pytest.mark.asyncio
async def test_preprocessing_options_gates_on_live_weka(client, monkeypatch) -> None:
    # weka_list_filters reports 3 of the 5 runnable filters present → those 3 are
    # available, the other 2 (standardize, discretize_numeric) are not.
    async def _fake_call(name, args):
        assert name == "weka_list_filters"
        return _FAKE_FILTERS

    monkeypatch.setattr(experiment_plan_service.weka_mcp, "call_tool", _fake_call)
    await _start(client)

    resp = await client.get("/api/experiment-plans/preprocessing-options")
    assert resp.status_code == 200
    options = {o["id"]: o for o in resp.json()}
    # All five runnable steps are offered, each with a label + description.
    assert set(options) == {
        "impute_missing", "normalize", "standardize",
        "one_hot_encode", "discretize_numeric",
    }
    assert all(options[i]["label"] and options[i]["description"] for i in options)
    assert options["impute_missing"]["available"] is True
    assert options["normalize"]["available"] is True
    assert options["one_hot_encode"]["available"] is True
    assert options["standardize"]["available"] is False
    assert options["discretize_numeric"]["available"] is False


@pytest.mark.asyncio
async def test_preprocessing_options_degrades_when_weka_down(client, monkeypatch) -> None:
    # A WEKA read failure must not break the modal: the runnable set is still returned,
    # every step marked available (the executor's drop-and-warn is the final safety net).
    async def _boom(name, args):
        raise experiment_plan_service.weka_mcp.WekaMcpError("weka-mcp unreachable")

    monkeypatch.setattr(experiment_plan_service.weka_mcp, "call_tool", _boom)
    await _start(client)

    resp = await client.get("/api/experiment-plans/preprocessing-options")
    assert resp.status_code == 200
    options = resp.json()
    assert len(options) == 5
    assert all(o["available"] is True for o in options)


# --- edit preprocessing (new version, needs re-confirm) -----------------------

@pytest.mark.asyncio
async def test_revise_preprocessing_creates_new_version(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(preprocessing_steps=["impute_missing"]),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["normalize", "one_hot_encode"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["preprocessingSteps"] == ["normalize", "one_hot_encode"]
    assert body["version"] == v1.version + 1
    assert body["confirmed"] is False
    # The rest of the plan carries over unchanged.
    assert body["candidateModelIds"] == v1.candidate_model_ids
    assert body["targetColumn"] == v1.target_column


@pytest.mark.asyncio
async def test_revise_preprocessing_unconfirms(client, db_session) -> None:
    # Editing a CONFIRMED plan supersedes it with an unconfirmed version, so the user
    # must re-confirm before Run unlocks.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": []},
    )
    assert resp.status_code == 200
    assert resp.json()["confirmed"] is False
    # The confirmed v1 is untouched (immutable); the new version shadows it as latest.
    latest = await client.get(
        "/api/experiment-plans/latest", params={"datasetId": ds.id}
    )
    # /latest prefers the confirmed v1 until the new version is itself confirmed.
    assert latest.json()["id"] == v1.id
    assert latest.json()["confirmed"] is True


@pytest.mark.asyncio
async def test_revise_preprocessing_rejects_offlist_step(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["impute_missing", "remove_outliers"]},
    )
    assert resp.status_code == 422
    # No new version was written — v1 is still the latest.
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 1


@pytest.mark.asyncio
async def test_revise_preprocessing_404_for_unknown_plan(client) -> None:
    await _start(client)
    resp = await client.put(
        "/api/experiment-plans/expplan_nope_v1/preprocessing",
        json={"preprocessingSteps": []},
    )
    assert resp.status_code == 404


# --- edit evaluation (new version, needs re-confirm) ---------------------------

def _eval_body(**overrides) -> dict:
    base = dict(
        evaluationMethod="cross_validation",
        cvFolds=10,
        splitSeed=42,
        splitTrainPercent=66.0,
        splitPreserveOrder=False,
    )
    base.update(overrides)
    return base


@pytest.mark.asyncio
async def test_new_plan_defaults_to_the_service_evaluation_params(client, db_session) -> None:
    # The LLM never proposes cv_folds/split_seed/etc — every newly saved plan (and its
    # response) starts at the service defaults.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    resp = await client.get("/api/experiment-plans/latest", params={"datasetId": ds.id})
    body = resp.json()
    assert body["id"] == v1.id
    assert body["cvFolds"] == experiment_plan_service.DEFAULT_CV_FOLDS == 5
    assert body["splitSeed"] == 42
    assert body["splitTrainPercent"] == 66.0
    assert body["splitPreserveOrder"] is False
    assert body["recommendedEvaluationMethod"] == "cross_validation"


@pytest.mark.asyncio
async def test_revise_evaluation_creates_new_version(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation",
        json=_eval_body(
            evaluationMethod="percentage_split",
            splitTrainPercent=80.0,
            splitSeed=7,
            splitPreserveOrder=True,
        ),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["evaluationMethod"] == "percentage_split"
    assert body["splitTrainPercent"] == 80.0
    assert body["splitSeed"] == 7
    assert body["splitPreserveOrder"] is True
    assert body["version"] == v1.version + 1
    assert body["confirmed"] is False
    # The rest of the plan carries over unchanged.
    assert body["candidateModelIds"] == v1.candidate_model_ids
    assert body["preprocessingSteps"] == v1.preprocessing_steps


@pytest.mark.asyncio
async def test_revise_evaluation_unconfirms(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation", json=_eval_body(cvFolds=5)
    )
    assert resp.status_code == 200
    assert resp.json()["confirmed"] is False
    latest = await client.get(
        "/api/experiment-plans/latest", params={"datasetId": ds.id}
    )
    assert latest.json()["id"] == v1.id
    assert latest.json()["confirmed"] is True


@pytest.mark.asyncio
async def test_revise_evaluation_rejects_unsupported_method(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation",
        json=_eval_body(evaluationMethod="bootstrap"),
    )
    assert resp.status_code == 422
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 1


@pytest.mark.asyncio
async def test_revise_evaluation_rejects_bad_folds(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation", json=_eval_body(cvFolds=1)
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_revise_evaluation_rejects_bad_train_percent(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation",
        json=_eval_body(evaluationMethod="percentage_split", splitTrainPercent=0.0),
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_revise_evaluation_404_for_unknown_plan(client) -> None:
    await _start(client)
    resp = await client.put(
        "/api/experiment-plans/expplan_nope_v1/evaluation", json=_eval_body()
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_evaluation_edit_does_not_reset_recommended_models_or_preprocessing(
    client, db_session
) -> None:
    # Cross-field pinning: an EVALUATION edit must carry the frozen preprocessing/model
    # recommendation snapshots forward unchanged.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree", "ensemble"]),
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation",
        json=_eval_body(evaluationMethod="percentage_split"),
    )
    body = resp.json()
    assert body["recommendedModelIds"] == ["baseline", "interpretable_tree", "ensemble"]
    assert body["recommendedPreprocessingSteps"] == ["impute_missing", "normalize"]


@pytest.mark.asyncio
async def test_preprocessing_edit_does_not_reset_evaluation_params(
    client, db_session
) -> None:
    # And the reverse: a PREPROCESSING edit must carry the evaluation params/pill
    # forward unchanged, not reset them to the module defaults.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    r2 = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation",
        json=_eval_body(
            evaluationMethod="percentage_split", splitTrainPercent=90.0, splitSeed=3
        ),
    )
    v2_id = r2.json()["id"]

    resp = await client.put(
        f"/api/experiment-plans/{v2_id}/preprocessing",
        json={"preprocessingSteps": ["standardize"]},
    )
    body = resp.json()
    assert body["evaluationMethod"] == "percentage_split"
    assert body["splitTrainPercent"] == 90.0
    assert body["splitSeed"] == 3
    assert body["recommendedEvaluationMethod"] == "cross_validation"


@pytest.mark.asyncio
async def test_recommended_evaluation_method_survives_a_second_edit(
    client, db_session
) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    r2 = await client.put(
        f"/api/experiment-plans/{v1.id}/evaluation",
        json=_eval_body(evaluationMethod="percentage_split"),
    )
    v2_id = r2.json()["id"]
    r3 = await client.put(
        f"/api/experiment-plans/{v2_id}/evaluation", json=_eval_body(cvFolds=5)
    )
    assert r3.json()["recommendedEvaluationMethod"] == "cross_validation"


@pytest.mark.asyncio
async def test_to_response_evaluation_params_legacy_fallback(client, db_session) -> None:
    # A row saved before these columns existed (null) falls back to the module defaults
    # / its own current method, so a legacy plan still renders sensible values.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    v1.cv_folds = None
    v1.split_seed = None
    v1.split_train_percent = None
    v1.split_preserve_order = None
    v1.recommended_evaluation_method = None
    await db_session.commit()

    body = experiment_plan_service.to_response(v1)
    assert body["cv_folds"] == experiment_plan_service.DEFAULT_CV_FOLDS == 5
    assert body["split_seed"] == 42
    assert body["split_train_percent"] == 66.0
    assert body["split_preserve_order"] is False
    assert body["recommended_evaluation_method"] == "cross_validation"


# --- per-step preprocessing rationale (Recommended pill + "why") --------------

@pytest.mark.asyncio
async def test_rationale_round_trips_through_save_and_response(client, db_session) -> None:
    # The planner's per-step reasons persist and surface (camelCase) on the wire.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    row = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    assert row.preprocessing_rationale == {
        "impute_missing": "Some rows in 'monthly_spend' are blank.",
        "normalize": "'monthly_spend' spans a much wider range than the other inputs.",
    }
    body = experiment_plan_service.to_response(row)
    assert body["preprocessing_rationale"]["impute_missing"]


@pytest.mark.asyncio
async def test_save_drops_rationale_for_unchosen_and_empty(client, db_session) -> None:
    # The list→dict collapse sanitises: a reason for a step not in preprocessing_steps,
    # an empty reason, and a duplicate step are all handled (dropped / first-wins), not
    # 422. Use model_construct so we can feed a "dirty" list.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    dirty = ExperimentPlan.model_construct(
        task_type="classification",
        target_column="churned",
        excluded_columns=["customer_id"],
        preprocessing_steps=["impute_missing"],
        preprocessing_rationale=[
            PreprocessingReason(step="impute_missing", reason="  Blanks in 'monthly_spend'.  "),  # kept + trimmed
            PreprocessingReason(step="impute_missing", reason="a duplicate, ignored"),  # first-wins
            PreprocessingReason(step="one_hot_encode", reason="not a chosen step"),  # dropped (unchosen)
            PreprocessingReason(step="normalize", reason="   "),  # dropped (empty)
        ],
        candidate_model_ids=["baseline", "interpretable_tree"],
        evaluation_method="cross_validation",
        primary_metric="f1",
        secondary_metrics=[],
        rationale="x",
        limitations=[],
        requires_user_confirmation=True,
    )
    row = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=dirty,
    )
    assert row.preprocessing_rationale == {"impute_missing": "Blanks in 'monthly_spend'."}


@pytest.mark.asyncio
async def test_revise_preprocessing_prunes_stale_rationale(client, db_session) -> None:
    # Editing steps: the removed step's reason drops; the kept step's reason stays; a
    # newly-added step gets no dynamic reason (it falls back to static text in the UI).
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    assert set(v1.preprocessing_rationale) == {"impute_missing", "normalize"}

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["normalize", "one_hot_encode"]},
    )
    assert resp.status_code == 200
    rationale = resp.json()["preprocessingRationale"]
    assert "impute_missing" not in rationale          # removed step's reason dropped
    assert rationale["normalize"]                       # kept step's reason retained
    assert "one_hot_encode" not in rationale            # newly-added step has no reason


# --- pinned "Recommended" (frozen original proposal, does not drift on edit) --

@pytest.mark.asyncio
async def test_propose_freezes_recommended_from_own_plan(client, db_session) -> None:
    # The first (proposed) version's recommended_* == its own steps/rationale.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    assert v1.recommended_preprocessing_steps == ["impute_missing", "normalize"]
    assert set(v1.recommended_preprocessing_rationale) == {"impute_missing", "normalize"}


@pytest.mark.asyncio
async def test_edit_does_not_change_recommended(client, db_session) -> None:
    # The regression test for the drift bug: editing the steps must NOT move the frozen
    # recommendation — it stays pinned to the original v1 proposal.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["one_hot_encode"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    # Current selection reflects the edit...
    assert body["preprocessingSteps"] == ["one_hot_encode"]
    # ...but the recommendation stays pinned to the original v1 steps + rationale.
    assert body["recommendedPreprocessingSteps"] == ["impute_missing", "normalize"]
    assert set(body["recommendedPreprocessingRationale"]) == {"impute_missing", "normalize"}


@pytest.mark.asyncio
async def test_recommended_survives_a_second_edit(client, db_session) -> None:
    # Carried forward across MULTIPLE edits (v1 → v2 → v3), never re-derived from v(n-1).
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    r2 = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["standardize"]},
    )
    v2_id = r2.json()["id"]
    r3 = await client.put(
        f"/api/experiment-plans/{v2_id}/preprocessing",
        json={"preprocessingSteps": ["one_hot_encode", "discretize_numeric"]},
    )
    assert r3.json()["recommendedPreprocessingSteps"] == ["impute_missing", "normalize"]


@pytest.mark.asyncio
async def test_recommended_empty_original_carries_as_empty(client, db_session) -> None:
    # Guards the `is not None` sentinel against the [] falsy trap: an original with NO
    # preprocessing must stay recommended==[] after an edit that ADDS a step.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(preprocessing_steps=[], preprocessing_rationale=[]),
    )
    assert v1.recommended_preprocessing_steps == []

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["normalize"]},
    )
    assert resp.status_code == 200
    # The edit added a step, but the frozen original stays empty (did not drift to it).
    assert resp.json()["recommendedPreprocessingSteps"] == []


@pytest.mark.asyncio
async def test_to_response_recommended_legacy_fallback(client, db_session) -> None:
    # A row saved before the recommended_* columns existed (null) falls back to its own
    # current steps/rationale in the projection, so the pill still renders.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    v1.recommended_preprocessing_steps = None
    v1.recommended_preprocessing_rationale = None
    await db_session.commit()

    body = experiment_plan_service.to_response(v1)
    assert body["recommended_preprocessing_steps"] == ["impute_missing", "normalize"]
    assert set(body["recommended_preprocessing_rationale"]) == {"impute_missing", "normalize"}


# --- model options (approved registry, static per task type) ------------------

@pytest.mark.asyncio
async def test_model_options_returns_approved_set_for_task_type(client) -> None:
    # The model editor's options are the approved semantic ids for the task type, each
    # with a label + description, all available (a closed, startup-validated registry).
    await _start(client)
    resp = await client.get(
        "/api/experiment-plans/model-options", params={"taskType": "classification"}
    )
    assert resp.status_code == 200
    options = {o["id"]: o for o in resp.json()}
    # The original 4 ids are still present, plus the expanded curated registry.
    assert {"baseline", "interpretable_tree", "linear_model", "ensemble"} <= set(options)
    assert len(options) > 4
    assert all(options[i]["label"] and options[i]["description"] for i in options)
    assert all(options[i]["available"] is True for i in options)
    assert all(options[i]["family"] for i in options)
    # Only baseline is flagged as the always-included model (locked in the modal).
    assert options["baseline"]["isBaseline"] is True
    assert options["interpretable_tree"]["isBaseline"] is False


@pytest.mark.asyncio
async def test_model_options_empty_for_unknown_task_type(client) -> None:
    # An unknown task type degrades to an empty list (the modal shows "no options"),
    # not a 500.
    await _start(client)
    resp = await client.get(
        "/api/experiment-plans/model-options", params={"taskType": "clustering"}
    )
    assert resp.status_code == 200
    assert resp.json() == []


# --- dataset-conditional model eligibility (MODEL_CONSTRAINTS) ------------------

def _eligibility_dataset(attributes, summary=None) -> Dataset:
    """An in-memory Dataset (never persisted) for the pure eligibility helpers."""
    return Dataset(
        id="dataset_eligibility",
        study_session_id="session_eligibility",
        weka_name="w",
        original_filename="f.csv",
        status="ready",
        attributes=attributes,
        summary=summary,
        preview=[],
    )


def test_ineligibility_empty_for_binary_target_with_count_inputs() -> None:
    ds = _eligibility_dataset(
        [
            {"name": "spend", "type": "numeric"},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ]
    )
    assert experiment_plan_service.model_ineligibility(ds, "churned") == {}


def test_binary_only_models_gated_on_a_multiclass_target() -> None:
    ds = _eligibility_dataset(
        [
            {"name": "spend", "type": "numeric"},
            {"name": "tier", "type": "nominal", "values": ["low", "mid", "high"]},
        ]
    )
    ineligible = experiment_plan_service.model_ineligibility(ds, "tier")
    assert set(ineligible) == {"stochastic_gradient", "voted_perceptron"}
    assert "two categories" in ineligible["stochastic_gradient"]


def test_multinomial_bayes_gated_on_a_nominal_input() -> None:
    ds = _eligibility_dataset(
        [
            {"name": "plan_name", "type": "nominal", "values": ["a", "b"]},
            {"name": "spend", "type": "numeric"},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ]
    )
    ineligible = experiment_plan_service.model_ineligibility(ds, "churned")
    assert set(ineligible) == {"multinomial_bayes"}


def test_multinomial_bayes_gated_on_a_negative_summary_minimum() -> None:
    ds = _eligibility_dataset(
        [
            {"name": "balance", "type": "numeric"},
            {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
        ],
        summary=[{"name": "balance", "type": "numeric", "numeric": {"min": -120.5}}],
    )
    ineligible = experiment_plan_service.model_ineligibility(ds, "churned")
    assert set(ineligible) == {"multinomial_bayes"}
    # A missing summary is not disqualifying — the type check is the load-bearing one.
    ds_no_summary = _eligibility_dataset(ds.attributes, summary=None)
    assert experiment_plan_service.model_ineligibility(ds_no_summary, "churned") == {}


def test_validate_plan_rejects_a_dataset_ineligible_candidate() -> None:
    ds = _eligibility_dataset(
        [
            {"name": "spend", "type": "numeric"},
            {"name": "tier", "type": "nominal", "values": ["low", "mid", "high"]},
        ]
    )
    plan = _plan(
        target_column="tier",
        excluded_columns=[],
        candidate_model_ids=["baseline", "stochastic_gradient"],
    )
    with pytest.raises(experiment_plan_service.InvalidPlan, match="cannot run on this dataset"):
        experiment_plan_service._validate_plan(ds, plan)


@pytest.mark.asyncio
async def test_model_options_route_gates_by_plan_dataset(client, db_session) -> None:
    # With a planId whose dataset has a 3-class target, the two binary-only models come
    # back unavailable with a participant-facing reason; everything else stays available.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.attributes = [
        {"name": "customer_id", "type": "numeric"},
        {"name": "monthly_spend", "type": "numeric"},
        {"name": "churned", "type": "nominal", "values": ["yes", "no", "maybe"]},
    ]
    await db_session.commit()
    row = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )

    resp = await client.get(
        "/api/experiment-plans/model-options",
        params={"taskType": "classification", "planId": row.id},
    )
    assert resp.status_code == 200
    options = {o["id"]: o for o in resp.json()}
    for gated in ("stochastic_gradient", "voted_perceptron"):
        assert options[gated]["available"] is False
        assert options[gated]["unavailableReason"]
    assert options["ensemble"]["available"] is True
    assert options["ensemble"]["unavailableReason"] is None


@pytest.mark.asyncio
async def test_propose_plan_prompt_omits_dataset_ineligible_ids(
    client, db_session, monkeypatch
) -> None:
    # The planner prompt's closed id list must not offer a model the dataset cannot run.
    fake = _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.attributes = [
        {"name": "customer_id", "type": "numeric"},
        {"name": "monthly_spend", "type": "numeric"},
        {"name": "churned", "type": "nominal", "values": ["yes", "no", "maybe"]},
    ]
    await db_session.commit()

    await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )
    human = fake.messages[-1][1]
    assert "stochastic_gradient" not in human
    assert "voted_perceptron" not in human
    assert "ensemble" in human


@pytest.mark.asyncio
async def test_propose_plan_drops_a_dataset_ineligible_slip(
    client, db_session, monkeypatch
) -> None:
    # Even though the prompt never offers it, an LLM slip naming an ineligible id is
    # dropped (recoverable) rather than 422-ing the whole proposal via _validate_plan.
    _patch(
        monkeypatch,
        plan=_plan(
            candidate_model_ids=["baseline", "stochastic_gradient", "ensemble"]
        ),
    )
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.attributes = [
        {"name": "customer_id", "type": "numeric"},
        {"name": "monthly_spend", "type": "numeric"},
        {"name": "churned", "type": "nominal", "values": ["yes", "no", "maybe"]},
    ]
    await db_session.commit()

    plan = await experiment_plan_service.propose_plan(
        db_session,
        dataset=ds,
        study_session_id=sid,
        task_type="classification",
        target_column="churned",
    )
    assert plan.candidate_model_ids == ["baseline", "ensemble"]


# --- edit models (new version, needs re-confirm) ------------------------------

@pytest.mark.asyncio
async def test_revise_models_creates_new_version(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree"]),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "linear_model", "ensemble"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    # Normalised to registry order (baseline first).
    assert body["candidateModelIds"] == ["baseline", "linear_model", "ensemble"]
    assert body["version"] == v1.version + 1
    assert body["confirmed"] is False
    # The rest of the plan carries over unchanged.
    assert body["preprocessingSteps"] == v1.preprocessing_steps
    assert body["targetColumn"] == v1.target_column


@pytest.mark.asyncio
async def test_revise_models_always_keeps_baseline(client, db_session) -> None:
    # baseline is always included even if the request omits it (the executor prepends it
    # regardless; results stay interpretable).
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["interpretable_tree"]},  # no baseline
    )
    assert resp.status_code == 200
    assert resp.json()["candidateModelIds"] == ["baseline", "interpretable_tree"]


@pytest.mark.asyncio
async def test_revise_models_unconfirms(client, db_session) -> None:
    # Editing a CONFIRMED plan supersedes it with an unconfirmed version.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "ensemble"]},
    )
    assert resp.status_code == 200
    assert resp.json()["confirmed"] is False
    # /latest still prefers the confirmed v1 until the new version is itself confirmed.
    latest = await client.get(
        "/api/experiment-plans/latest", params={"datasetId": ds.id}
    )
    assert latest.json()["id"] == v1.id
    assert latest.json()["confirmed"] is True


@pytest.mark.asyncio
async def test_revise_models_rejects_offlist_model(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "deep_neural_net"]},
    )
    assert resp.status_code == 422
    # No new version was written — v1 is still the only row.
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 1


@pytest.mark.asyncio
async def test_revise_models_404_for_unknown_plan(client) -> None:
    await _start(client)
    resp = await client.put(
        "/api/experiment-plans/expplan_nope_v1/models",
        json={"candidateModelIds": ["baseline"]},
    )
    assert resp.status_code == 404


# --- pinned model "Recommended" (frozen original, does not drift on edit) ------

@pytest.mark.asyncio
async def test_propose_freezes_recommended_models_from_own_plan(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree", "ensemble"]),
    )
    assert v1.recommended_model_ids == ["baseline", "interpretable_tree", "ensemble"]


@pytest.mark.asyncio
async def test_model_edit_does_not_change_recommended(client, db_session) -> None:
    # The model counterpart to the preprocessing drift test: editing the models must NOT
    # move the frozen recommendation.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree", "ensemble"]),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "linear_model"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    # Current selection reflects the edit...
    assert body["candidateModelIds"] == ["baseline", "linear_model"]
    # ...but the recommendation stays pinned to the original v1 models.
    assert body["recommendedModelIds"] == ["baseline", "interpretable_tree", "ensemble"]


@pytest.mark.asyncio
async def test_preprocessing_edit_does_not_reset_recommended_models(client, db_session) -> None:
    # Cross-field pinning: a PREPROCESSING edit must carry the frozen MODEL recommendation
    # forward unchanged (and vice-versa), so neither pill is reset by the other's edit.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree", "ensemble"]),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["standardize"]},
    )
    assert resp.status_code == 200
    assert resp.json()["recommendedModelIds"] == ["baseline", "interpretable_tree", "ensemble"]


@pytest.mark.asyncio
async def test_recommended_models_survive_a_second_edit(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree", "ensemble"]),
    )
    r2 = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "linear_model"]},
    )
    v2_id = r2.json()["id"]
    r3 = await client.put(
        f"/api/experiment-plans/{v2_id}/models",
        json={"candidateModelIds": ["baseline", "ensemble"]},
    )
    assert r3.json()["recommendedModelIds"] == ["baseline", "interpretable_tree", "ensemble"]


@pytest.mark.asyncio
async def test_to_response_recommended_models_legacy_fallback(client, db_session) -> None:
    # A row saved before recommended_model_ids existed (null) falls back to its own current
    # candidate models in the projection, so the pill still renders.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    v1.recommended_model_ids = None
    await db_session.commit()

    body = experiment_plan_service.to_response(v1)
    assert body["recommended_model_ids"] == ["baseline", "interpretable_tree", "ensemble"]


# --- model presets (expanded registry) -----------------------------------------

def test_registry_resolves_every_new_id_for_both_task_types() -> None:
    from app.agents import model_registry

    for task_type in ("classification", "regression"):
        for model_id in model_registry.approved_ids(task_type):  # type: ignore[arg-type]
            weka_class = model_registry.resolve(task_type, model_id)  # type: ignore[arg-type]
            assert weka_class.startswith("weka.classifiers.")
            # Every id also has a structural family.
            assert model_registry.family(model_id) != "other"


@pytest.mark.asyncio
async def test_save_plan_persists_and_returns_valid_presets(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    assert set(v1.preset_model_ids) == {
        "recommended_starter",
        "explainability_first",
        "accuracy_oriented",
    }
    assert v1.preset_model_ids["recommended_starter"] == v1.recommended_model_ids
    assert set(v1.preset_descriptions) == set(v1.preset_model_ids)

    body = experiment_plan_service.to_response(v1)
    assert body["preset_model_ids"] == v1.preset_model_ids
    assert body["preset_descriptions"] == v1.preset_descriptions
    # candidate_model_ids exactly equals the starter preset at propose time.
    assert body["active_preset"] == "recommended_starter"


@pytest.mark.asyncio
async def test_model_edit_updates_active_preset(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    # Switch to the explainability_first preset's exact set.
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "interpretable_tree"]},
    )
    assert resp.status_code == 200
    assert resp.json()["activePreset"] == "explainability_first"

    # An off-preset custom set matches none of the three.
    v2_id = resp.json()["id"]
    resp2 = await client.put(
        f"/api/experiment-plans/{v2_id}/models",
        json={"candidateModelIds": ["baseline", "linear_model", "ensemble"]},
    )
    assert resp2.status_code == 200
    assert resp2.json()["activePreset"] is None


@pytest.mark.asyncio
async def test_model_edit_does_not_reset_preset_snapshot(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    original_presets = v1.preset_model_ids

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "ensemble"]},
    )
    assert resp.status_code == 200
    assert resp.json()["presetModelIds"] == original_presets


@pytest.mark.asyncio
async def test_preprocessing_edit_does_not_reset_preset_snapshot(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    original_presets = v1.preset_model_ids

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/preprocessing",
        json={"preprocessingSteps": ["standardize"]},
    )
    assert resp.status_code == 200
    assert resp.json()["presetModelIds"] == original_presets


@pytest.mark.asyncio
async def test_to_response_preset_legacy_fallback(client, db_session) -> None:
    # A row saved before preset_model_ids existed (null) degrades to empty presets,
    # not a crash — the editor falls back to a custom-only view for it.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )
    v1.preset_model_ids = None
    v1.preset_descriptions = None
    await db_session.commit()

    body = experiment_plan_service.to_response(v1)
    assert body["preset_model_ids"] == {}
    assert body["preset_descriptions"] == {}
    assert body["active_preset"] is None


def test_propose_plan_substitutes_default_presets_when_llm_output_is_malformed() -> None:
    # Missing a required name.
    from glamli_contracts import ModelPresetOffer

    from app.agents import model_registry
    from app.services.experiment_plan_service import _default_presets, _valid_presets

    bad = [
        ModelPresetOffer(
            name="recommended_starter", model_ids=["baseline"], description="x"
        ),
        ModelPresetOffer(
            name="explainability_first", model_ids=["baseline"], description="x"
        ),
    ]
    assert _valid_presets(bad, "classification", ["baseline"]) is False

    # An id outside the approved registry.
    bad2 = [
        ModelPresetOffer(name=n, model_ids=["baseline", "not_a_real_model"], description="x")
        for n in model_registry.PRESET_NAMES
    ]
    assert _valid_presets(bad2, "classification", ["baseline"]) is False

    # An empty preset.
    bad3 = [
        ModelPresetOffer(name=n, model_ids=[], description="x")
        for n in model_registry.PRESET_NAMES
    ]
    assert _valid_presets(bad3, "classification", ["baseline"]) is False

    # The fallback substitutes the static defaults, with the starter preset pinned to
    # the LLM's own candidate_model_ids.
    fallback = _default_presets("classification", ["baseline", "interpretable_tree"])
    assert {p.name for p in fallback} == set(model_registry.PRESET_NAMES)
    starter = next(p for p in fallback if p.name == "recommended_starter")
    assert starter.model_ids == ["baseline", "interpretable_tree"]
    assert _valid_presets(fallback, "classification", ["baseline", "interpretable_tree"]) is True


# --- metric normalisation (WEKA-anchored vocabulary) --------------------------

def _raw_plan(**overrides) -> ExperimentPlan:
    """An ExperimentPlan carrying raw (pre-normalisation) metric strings.

    The contract's metric fields are a Literal, so a friendly name like "F1-score"
    can't be constructed normally — use model_construct to simulate what a non-strict
    LLM backend hands to save_plan before normalisation."""
    base = dict(
        task_type="classification",
        target_column="churned",
        excluded_columns=["customer_id"],
        preprocessing_steps=[],
        preprocessing_rationale=[],
        candidate_model_ids=["baseline", "interpretable_tree"],
        evaluation_method="cross_validation",
        primary_metric="f1",
        secondary_metrics=[],
        rationale="x",
        limitations=[],
        requires_user_confirmation=True,
    )
    base.update(overrides)
    return ExperimentPlan.model_construct(**base)


@pytest.mark.asyncio
async def test_save_normalises_friendly_metric_names(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    # LLM emits "F1-score" (primary) and a mix of aliases + an unusable metric.
    row = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_raw_plan(primary_metric="F1-score", secondary_metrics=["Accuracy", "AUC"]),
    )
    # Persisted as canonical WEKA-backed ids; "AUC" (not WEKA-producible) is dropped.
    assert row.primary_metric == "f1"
    assert row.secondary_metrics == ["accuracy"]


@pytest.mark.asyncio
async def test_save_rejects_unmappable_primary_metric(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    with pytest.raises(experiment_plan_service.InvalidPlan):
        await experiment_plan_service.save_plan(
            db_session, dataset=ds, study_session_id=sid,
            plan=_raw_plan(primary_metric="AUC"),  # no WEKA single-number equivalent
        )


# --- endpoint wiring ----------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_returns_plan(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _confirm_domain(client, sid, ds)

    resp = await client.post(
        "/api/experiment-plans",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["taskType"] == "classification"
    assert body["primaryMetric"] == "f1"
    assert body["candidateModelIds"] == ["baseline", "interpretable_tree", "ensemble"]
    assert body["confirmed"] is False
    assert body["id"]


@pytest.mark.asyncio
async def test_endpoint_404_for_unknown_dataset(client) -> None:
    sid = await _start(client)
    resp = await client.post(
        "/api/experiment-plans",
        json={"datasetId": "dataset_nope", "studySessionId": sid},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_endpoint_422_when_dataset_not_ready(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    ds.status = "uploading"
    db_session.add(ds)
    await db_session.commit()

    resp = await client.post(
        "/api/experiment-plans",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_422_without_confirmed_domain_spec(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    # No domain spec persisted → nothing to plan for.
    resp = await client.post(
        "/api/experiment-plans",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    assert resp.status_code == 422


# --- confirm → Run-gate flip --------------------------------------------------

@pytest.mark.asyncio
async def test_confirm_flips_run_gate(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _confirm_domain(client, sid, ds)

    # Create the plan, then drive the session to the setup stage.
    created = await client.post(
        "/api/experiment-plans",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    plan_id = created.json()["id"]
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "setup"})

    # Unconfirmed → run is blocked.
    before = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "run" not in before["allowedTransitions"]
    assert "run" in before["blocked"]
    # The dataset resolves, but an unconfirmed plan is not handed back: a client that
    # ran it would only get a 409.
    assert before["datasetId"] == ds.id
    assert before["experimentPlanId"] is None

    # Confirm → run becomes allowed.
    confirmed = await client.post(f"/api/experiment-plans/{plan_id}/confirm")
    assert confirmed.status_code == 200
    assert confirmed.json()["confirmed"] is True

    after = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "run" in after["allowedTransitions"]
    assert after["experimentPlanId"] == plan_id


@pytest.mark.asyncio
async def test_confirm_404_for_unknown_plan(client) -> None:
    await _start(client)
    resp = await client.post("/api/experiment-plans/expplan_nope_v1/confirm")
    assert resp.status_code == 404


# --- GET latest plan (Run stage resolves the plan without transient client state) ---

@pytest.mark.asyncio
async def test_latest_returns_plan_with_confirmed_flag(client, db_session, monkeypatch) -> None:
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _confirm_domain(client, sid, ds)
    created = await client.post(
        "/api/experiment-plans",
        json={"datasetId": ds.id, "studySessionId": sid},
    )
    plan_id = created.json()["id"]

    # Latest reflects the unconfirmed plan first, then the confirmed state.
    latest = await client.get("/api/experiment-plans/latest", params={"datasetId": ds.id})
    assert latest.status_code == 200
    assert latest.json()["id"] == plan_id
    assert latest.json()["confirmed"] is False

    await client.post(f"/api/experiment-plans/{plan_id}/confirm")
    latest2 = await client.get("/api/experiment-plans/latest", params={"datasetId": ds.id})
    assert latest2.json()["id"] == plan_id
    assert latest2.json()["confirmed"] is True


@pytest.mark.asyncio
async def test_latest_404_when_dataset_has_no_plan(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.get("/api/experiment-plans/latest", params={"datasetId": ds.id})
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_latest_prefers_confirmed_over_newer_unconfirmed(client, db_session) -> None:
    # A dataset with v1 (confirmed) + a newer v2 (unconfirmed) — the exact state that
    # left Run stuck. /latest must return the CONFIRMED v1, not the max-version v2.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)
    v2 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    assert v2.version > v1.version and not v2.confirmed

    latest = await client.get("/api/experiment-plans/latest", params={"datasetId": ds.id})
    assert latest.status_code == 200
    assert latest.json()["id"] == v1.id
    assert latest.json()["confirmed"] is True


@pytest.mark.asyncio
async def test_latest_prefer_latest_returns_newest_over_confirmed(client, db_session) -> None:
    # Setup passes preferLatest=true: it must see the NEWEST version (the user's edit),
    # even when an older version is confirmed — so an unconfirmed edit doesn't revert on
    # refresh. Run keeps the default (confirmed-preferred), tested above.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)
    v2 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )

    latest = await client.get(
        "/api/experiment-plans/latest",
        params={"datasetId": ds.id, "preferLatest": "true"},
    )
    assert latest.status_code == 200
    assert latest.json()["id"] == v2.id           # the newest (edited) version
    assert latest.json()["confirmed"] is False
    # Default (Run's view) still resolves the confirmed v1 — unchanged.
    default = await client.get(
        "/api/experiment-plans/latest", params={"datasetId": ds.id}
    )
    assert default.json()["id"] == v1.id


# --- POST /experiment-plans churn guard (reuse an existing unconfirmed plan) ---

@pytest.mark.asyncio
async def test_create_reuses_existing_unconfirmed_plan(client, db_session, monkeypatch) -> None:
    # A re-POST when an unconfirmed plan exists must REUSE it — no LLM call, no new version.
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _confirm_domain(client, sid, ds)

    first = await client.post(
        "/api/experiment-plans", json={"datasetId": ds.id, "studySessionId": sid}
    )
    assert first.status_code == 200
    first_id = first.json()["id"]

    # Make a further propose a hard failure — if the guard works, it is never reached.
    async def _boom(*a, **k):
        raise AssertionError("propose_plan should not be called when reusing")

    monkeypatch.setattr(experiment_plan_service, "propose_plan", _boom)

    second = await client.post(
        "/api/experiment-plans", json={"datasetId": ds.id, "studySessionId": sid}
    )
    assert second.status_code == 200
    assert second.json()["id"] == first_id          # same plan reused
    # Exactly one version exists — no churn.
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 1


@pytest.mark.asyncio
async def test_create_proposes_a_new_draft_after_confirm(client, db_session, monkeypatch) -> None:
    # Once the latest plan is confirmed, a re-POST is a genuine new draft (falls through
    # the guard) → a new unconfirmed version is proposed.
    _patch(monkeypatch)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    await _confirm_domain(client, sid, ds)

    v1 = await client.post(
        "/api/experiment-plans", json={"datasetId": ds.id, "studySessionId": sid}
    )
    await client.post(f"/api/experiment-plans/{v1.json()['id']}/confirm")

    v2 = await client.post(
        "/api/experiment-plans", json={"datasetId": ds.id, "studySessionId": sid}
    )
    assert v2.json()["id"] != v1.json()["id"]
    assert v2.json()["version"] == 2
    assert v2.json()["confirmed"] is False


@pytest.mark.asyncio
async def test_get_latest_confirmed_service(db_session, client) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    # No confirmed plan yet → None.
    assert await experiment_plan_service.get_latest_confirmed(db_session, ds.id) is None
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)
    await experiment_plan_service.save_plan(  # newer unconfirmed
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    confirmed = await experiment_plan_service.get_latest_confirmed(db_session, ds.id)
    assert confirmed is not None and confirmed.id == v1.id


@pytest.mark.asyncio
async def test_run_gate_stays_unlocked_after_newer_unconfirmed_plan(
    client, db_session
) -> None:
    # Confirming v1 unlocks Run; a later unconfirmed v2 must NOT re-lock it.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "setup"})

    before = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "run" in before["allowedTransitions"]

    await experiment_plan_service.save_plan(  # newer unconfirmed v2
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    after = (await client.get(f"/api/study-sessions/{sid}/workflow")).json()
    assert "run" in after["allowedTransitions"]  # still unlocked


# --- edit metrics (new version, needs re-confirm) ------------------------------


@pytest.mark.asyncio
async def test_revise_metrics_creates_new_version(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(),
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/metrics",
        json={"primaryMetric": "accuracy", "secondaryMetrics": ["kappa"]},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["primaryMetric"] == "accuracy"
    assert body["secondaryMetrics"] == ["kappa"]
    assert body["version"] == v1.version + 1
    assert body["confirmed"] is False
    # The rest of the plan carries over unchanged.
    assert body["candidateModelIds"] == v1.candidate_model_ids
    assert body["targetColumn"] == v1.target_column


@pytest.mark.asyncio
async def test_revise_metrics_unconfirms(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )
    await experiment_plan_service.confirm_plan(db_session, plan_id=v1.id)

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/metrics",
        json={"primaryMetric": "accuracy", "secondaryMetrics": []},
    )
    assert resp.status_code == 200
    assert resp.json()["confirmed"] is False


@pytest.mark.asyncio
async def test_revise_metrics_rejects_offtask_primary(client, db_session) -> None:
    # A regression metric on a classification plan is not computable — reject the whole
    # save (422), and write no new version.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/metrics",
        json={"primaryMetric": "rmse", "secondaryMetrics": []},
    )
    assert resp.status_code == 422
    count = await db_session.scalar(
        select(func.count()).select_from(ExperimentPlanRow).where(
            ExperimentPlanRow.dataset_id == ds.id
        )
    )
    assert count == 1


@pytest.mark.asyncio
async def test_revise_metrics_drops_offtask_secondaries(client, db_session) -> None:
    # Off-task or duplicate secondaries are supplementary — they are dropped, not fatal,
    # while the primary is honoured. (rmse is regression-only; f1 == primary → dropped.)
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan()
    )

    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/metrics",
        json={"primaryMetric": "f1", "secondaryMetrics": ["accuracy", "rmse", "f1"]},
    )
    assert resp.status_code == 200
    assert resp.json()["secondaryMetrics"] == ["accuracy"]


@pytest.mark.asyncio
async def test_revise_metrics_404_for_unknown_plan(client) -> None:
    await _start(client)
    resp = await client.put(
        "/api/experiment-plans/expplan_nope_v1/metrics",
        json={"primaryMetric": "f1", "secondaryMetrics": []},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_new_plan_freezes_recommended_primary_metric(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(primary_metric="f1"),
    )
    resp = await client.get("/api/experiment-plans/latest", params={"datasetId": ds.id})
    body = resp.json()
    assert body["id"] == v1.id
    assert body["recommendedPrimaryMetric"] == "f1"


@pytest.mark.asyncio
async def test_recommended_primary_metric_survives_a_metric_edit(client, db_session) -> None:
    # Editing the primary metric must NOT move the frozen "Recommended" snapshot — the
    # pill stays pinned to the planner's original choice.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(primary_metric="f1"),
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/metrics",
        json={"primaryMetric": "accuracy", "secondaryMetrics": []},
    )
    body = resp.json()
    assert body["primaryMetric"] == "accuracy"
    assert body["recommendedPrimaryMetric"] == "f1"


@pytest.mark.asyncio
async def test_metric_snapshot_survives_a_different_editor(client, db_session) -> None:
    # Cross-field pinning: editing a DIFFERENT field (models) must carry the metric
    # recommendation snapshot forward unchanged.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(primary_metric="f1"),
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/models",
        json={"candidateModelIds": ["baseline", "interpretable_tree"]},
    )
    assert resp.json()["recommendedPrimaryMetric"] == "f1"


@pytest.mark.asyncio
async def test_metric_edit_does_not_reset_other_recommendations(client, db_session) -> None:
    # And the reverse: a METRIC edit must carry the frozen preprocessing/model/evaluation
    # recommendation snapshots forward unchanged.
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid,
        plan=_plan(candidate_model_ids=["baseline", "interpretable_tree", "ensemble"]),
    )
    resp = await client.put(
        f"/api/experiment-plans/{v1.id}/metrics",
        json={"primaryMetric": "accuracy", "secondaryMetrics": []},
    )
    body = resp.json()
    assert body["recommendedModelIds"] == ["baseline", "interpretable_tree", "ensemble"]
    assert body["recommendedPreprocessingSteps"] == ["impute_missing", "normalize"]
    assert body["recommendedEvaluationMethod"] == "cross_validation"


@pytest.mark.asyncio
async def test_metric_options_returns_approved_set_for_task_type(client) -> None:
    # The metric editor's options are the approved metric ids for the task type, each with
    # a label + description (a closed, WEKA-anchored table). No planId → none recommended.
    await _start(client)
    resp = await client.get(
        "/api/experiment-plans/metric-options", params={"taskType": "classification"}
    )
    assert resp.status_code == 200
    options = {o["id"]: o for o in resp.json()}
    assert set(options) == {"accuracy", "f1", "kappa"}
    assert all(options[i]["label"] and options[i]["description"] for i in options)
    assert all(options[i]["isPrimaryRecommended"] is False for i in options)


@pytest.mark.asyncio
async def test_metric_options_flags_recommended_primary_for_a_plan(client, db_session) -> None:
    sid = await _start(client)
    ds = await _ready_dataset(db_session, sid)
    v1 = await experiment_plan_service.save_plan(
        db_session, dataset=ds, study_session_id=sid, plan=_plan(primary_metric="f1"),
    )
    resp = await client.get(
        "/api/experiment-plans/metric-options",
        params={"taskType": "classification", "planId": v1.id},
    )
    options = {o["id"]: o for o in resp.json()}
    assert options["f1"]["isPrimaryRecommended"] is True
    assert options["accuracy"]["isPrimaryRecommended"] is False


@pytest.mark.asyncio
async def test_metric_options_empty_for_unknown_task_type(client) -> None:
    await _start(client)
    resp = await client.get(
        "/api/experiment-plans/metric-options", params={"taskType": "clustering"}
    )
    assert resp.status_code == 200
    assert resp.json() == []
