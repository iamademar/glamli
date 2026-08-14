"""Model Card agent tests (mirrors test_results_explainer.py's pattern).

The LLM (``structured_model``) is mocked. Locks: the four Python-computed answers
(baseline, metric_fit, generalization, errors) can NEVER be overridden by whatever
the "LLM" returns for those keys (the `model_copy(update=computed)` defence in
depth); the telemetry trail (``agent_runs``/``llm_calls``); and that an
LLM/validation failure is recorded as a failed run rather than swallowed.
"""

from __future__ import annotations

import pytest
from glamli_contracts import (
    CandidateResult,
    ModelCard,
    ModelCardAnswer,
    ModelCardVerdict,
    ModelReport,
)
from helpers import start_project_session
from sqlalchemy import select

from app.agents.llm import LLMNotConfigured
from app.core import ids
from app.models.agent_telemetry import AgentRun, LlmCall
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import CandidateResult as CandidateResultRow
from app.models.participant import Participant
from app.models.study import StudySession
from app.services import model_card_service
from app.services.dataset_familiarity_service import DEFAULT_FAMILIARITY_TONE, FAMILIARITY_TONE

pytestmark = pytest.mark.asyncio


_REPORT = ModelReport(
    selected_model_id="ensemble",
    selected_model_label="Random forest",
    primary_metric_name="accuracy",
    primary_metric_value=0.88,
    baseline_metric_value=0.60,
    candidate_results=[
        CandidateResult(model_id="baseline", model_label="Baseline", primary_metric_value=0.60, secondary_metrics={}),
        CandidateResult(model_id="ensemble", model_label="Random forest", primary_metric_value=0.88, secondary_metrics={}),
    ],
    confusion_matrix=[[50, 5], [4, 41]],
    class_distribution={"no": 55, "yes": 45},
    residual_summary=None,
    limitations=["small minority class"],
    warnings=[],
)


def _plan_row(**overrides) -> ExperimentPlanRow:
    defaults = dict(
        id="expplan_x_v1",
        dataset_id="dataset_x",
        study_session_id="session_x",
        version=1,
        task_type="classification",
        target_column="churned",
        evaluation_method="cross_validation",
        primary_metric="accuracy",
        preprocessing_steps=["one_hot_encode"],
        preprocessing_rationale={"one_hot_encode": "text categories need numbers"},
        limitations=["small minority class"],
    )
    defaults.update(overrides)
    return ExperimentPlanRow(**defaults)


def _candidate_row(**overrides) -> CandidateResultRow:
    defaults = dict(
        id="candidate_x",
        model_run_id="modelrun_x",
        model_id="ensemble",
        model_label="Random forest",
        weka_class="weka.classifiers.trees.RandomForest",
        primary_metric_value=0.88,
        raw_evaluation={"confusionMatrix": [[50, 5], [4, 41]], "classLabels": ["no", "yes"]},
        is_selected=True,
        is_baseline=False,
        failed=False,
    )
    defaults.update(overrides)
    return CandidateResultRow(**defaults)


def _fake_card(**overrides) -> ModelCard:
    """A ModelCard where the four computed fields (and the verdict status)
    deliberately carry WRONG values — used to assert the service overwrites them
    with the real computed answers/enforced status."""
    wrong = ModelCardAnswer(answer="WRONG — the LLM made this up", grounded_in=["nonsense"], computed=True)
    narrated = ModelCardAnswer(answer="narrated answer", grounded_in=["some fact"], computed=False)
    defaults = dict(
        verdict=ModelCardVerdict(
            status="recommended", headline="LLM headline", explanation="LLM explanation."
        ),
        minority_class_recall=None,
        confusion_matrix=None,
        class_labels=None,
        baseline=wrong,
        metric_fit=wrong,
        generalization=wrong,
        errors=wrong,
        leakage=narrated,
        features=narrated,
        usefulness=narrated,
        documentation=narrated,
    )
    defaults.update(overrides)
    return ModelCard(**defaults)


class _FakeStructured:
    def __init__(self, result):
        self._result = result
        self.messages = None

    async def ainvoke(self, messages):
        self.messages = messages
        return self._result


class _Boom:
    async def ainvoke(self, _messages):
        raise RuntimeError("model exploded")


async def _seed(session) -> str:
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
    await session.commit()
    return sid


async def _ready_dataset(session, study_session_id: str) -> Dataset:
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
    session.add(ds)
    await session.commit()
    await session.refresh(ds)
    return ds


async def test_computed_fields_always_win_over_the_llms_output(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(),
        report=_REPORT,
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert isinstance(card, ModelCard)
    # None of the four computed fields carry the LLM's deliberately-wrong text.
    for key in ("baseline", "metric_fit", "generalization", "errors"):
        answer = getattr(card, key)
        assert answer.answer != "WRONG — the LLM made this up"
        assert answer.computed is True
    # The narrated fields pass through from the LLM's output unchanged.
    assert card.leakage.answer == "narrated answer"
    assert card.leakage.computed is False


async def test_baseline_status_is_forced_to_baseline_only(db_session, monkeypatch):
    # The fake LLM deliberately claims "recommended" for a baseline candidate;
    # the service must force "baseline_only" regardless.
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(is_baseline=True, model_id="baseline", model_label="Baseline"),
        report=_REPORT,
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.verdict.status == "baseline_only"


async def test_non_baseline_status_passes_through_from_llm(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(is_baseline=False),
        report=_REPORT,
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.verdict.status == "recommended"  # the LLM's (unforced) pick stands


async def test_minority_class_recall_computed_for_binary_classification(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(),  # raw_evaluation confusionMatrix [[50,5],[4,41]]
        report=_REPORT,
        plan=_plan_row(task_type="classification"),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.minority_class_recall is not None
    assert card.minority_class_recall.class_label == "yes"
    assert card.minority_class_recall.actual == 45
    assert card.minority_class_recall.found == 41
    assert card.minority_class_recall.missed == 4
    assert card.minority_class_recall.recall == pytest.approx(0.911, abs=0.001)
    assert card.confusion_matrix == [[50, 5], [4, 41]]
    assert card.class_labels == ["no", "yes"]


async def test_minority_class_recall_none_for_regression(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(raw_evaluation=None, residual_summary={"mean": 0.1}),
        report=_REPORT,
        plan=_plan_row(task_type="regression", primary_metric="rmse"),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.minority_class_recall is None
    assert card.confusion_matrix is None
    assert card.class_labels is None


async def test_baseline_answer_reflects_beating_the_baseline(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(primary_metric_value=0.88),
        report=_REPORT,
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert "beat" in card.baseline.answer.lower() or "yes" in card.baseline.answer.lower()
    assert "0.88" in card.baseline.answer
    assert "0.6" in card.baseline.answer


async def test_regression_errors_use_residual_summary_when_present(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)
    plan = _plan_row(task_type="regression", primary_metric="rmse")
    candidate = _candidate_row(
        raw_evaluation=None,
        residual_summary={"mean": 0.1, "stddev": 0.4},
    )

    card = await model_card_service.build_model_card(
        db_session,
        candidate=candidate,
        report=_REPORT,
        plan=plan,
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert "residual" in card.errors.answer.lower()
    assert any("residual summary" in g for g in card.errors.grounded_in)


async def test_valid_card_and_telemetry(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(),
        report=_REPORT,
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None
    assert run.status == "completed"
    assert run.output_valid is True
    assert run.agent_role == "model_card"
    call = await db_session.scalar(select(LlmCall).where(LlmCall.agent_run_id == run.id))
    assert call is not None and call.status == "completed"
    assert call.structured_output_valid is True


async def test_uses_default_familiarity_tone_when_unrecorded(client, db_session, monkeypatch):
    fake = _FakeStructured(_fake_card())
    monkeypatch.setattr(model_card_service, "structured_model", lambda schema: fake)
    sid = await start_project_session(client)
    ds = await _ready_dataset(db_session, sid)

    await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(),
        report=_REPORT,
        plan=_plan_row(dataset_id=ds.id),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )

    tone_message = fake.messages[1][1]
    assert DEFAULT_FAMILIARITY_TONE in tone_message


@pytest.mark.parametrize("overall_familiarity", ["familiar", "somewhat_familiar", "unfamiliar"])
async def test_uses_the_dataset_familiarity_tone(
    client, db_session, monkeypatch, overall_familiarity
):
    fake = _FakeStructured(_fake_card())
    monkeypatch.setattr(model_card_service, "structured_model", lambda schema: fake)
    sid = await start_project_session(client)
    ds = await _ready_dataset(db_session, sid)
    resp = await client.put(
        f"/api/datasets/{ds.id}/familiarity",
        json={"studySessionId": sid, "overallFamiliarity": overall_familiarity},
    )
    assert resp.status_code == 200

    await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(),
        report=_REPORT,
        plan=_plan_row(dataset_id=ds.id),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )

    assert FAMILIARITY_TONE[overall_familiarity] in fake.messages[1][1]


async def test_llm_not_configured_propagates(db_session, monkeypatch):
    def _raise(_schema):
        raise LLMNotConfigured()

    monkeypatch.setattr(model_card_service, "structured_model", _raise)
    sid = await _seed(db_session)

    with pytest.raises(LLMNotConfigured):
        await model_card_service.build_model_card(
            db_session,
            candidate=_candidate_row(),
            report=_REPORT,
            plan=_plan_row(),
            domain=None,
            study_session_id=sid,
            model_run_id="modelrun_x",
        )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None
    assert run.status == "failed"
    assert run.error_code == "LLMNotConfigured"


async def test_model_failure_is_recorded_as_failed_run(db_session, monkeypatch):
    monkeypatch.setattr(model_card_service, "structured_model", lambda schema: _Boom())
    sid = await _seed(db_session)

    with pytest.raises(model_card_service.ModelCardError):
        await model_card_service.build_model_card(
            db_session,
            candidate=_candidate_row(),
            report=_REPORT,
            plan=_plan_row(),
            domain=None,
            study_session_id=sid,
            model_run_id="modelrun_x",
        )

    run = await db_session.scalar(select(AgentRun).where(AgentRun.study_session_id == sid))
    assert run is not None
    assert run.status == "failed"
    assert run.output_valid is False


# --- Review-checklist additions (6-item minimum review) -----------------------------

_CV_STATS = {
    "metric": "accuracy", "folds": 10,
    "scores": [0.86, 0.90, 0.88, 0.91, 0.89, 0.87, 0.90, 0.92, 0.88, 0.89],
    "mean": 0.89, "std": 0.017, "min": 0.86, "max": 0.92,
    # Train-vs-CV gap (review item 5 — overfitting). Well under the 0.05 threshold.
    "trainMean": 0.91, "gap": 0.02,
}
#: Same spread, but the model scores far better on rows it trained on — memorising.
_CV_STATS_OVERFIT = {**_CV_STATS, "trainMean": 0.99, "gap": 0.10}
_LEARNING_CURVE = [
    {"fraction": 0.25, "trainSize": 250, "metric": 0.80},
    {"fraction": 0.5, "trainSize": 500, "metric": 0.85},
    {"fraction": 1.0, "trainSize": 1000, "metric": 0.88},
]
_FEATURE_RANKING = [
    {"index": 1, "attribute": "monthly_spend", "merit": 0.41},
    {"index": 2, "attribute": "tenure", "merit": 0.22},
]


def _report_with_diagnostics(**overrides) -> ModelReport:
    return _REPORT.model_copy(update=dict(
        feature_ranking=_FEATURE_RANKING,
        learning_curve=_LEARNING_CURVE,
        **overrides,
    ))


async def test_cv_variation_and_overfitting_and_features_are_computed(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(cv_variation=_CV_STATS),
        report=_report_with_diagnostics(),
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    # cv_variation: computed from the fold stats, cites the real spread.
    assert card.cv_variation is not None and card.cv_variation.computed is True
    assert "0.86" in card.cv_variation.answer and "0.92" in card.cv_variation.answer
    # overfitting: a 0.02 train-vs-CV gap is narrow — generalising, not memorising.
    assert card.overfitting is not None and card.overfitting.computed is True
    assert "memorising" in card.overfitting.answer
    assert "0.91" in card.overfitting.answer and "0.89" in card.overfitting.answer
    # features: upgraded from narrated to computed, names the top-ranked column.
    assert card.features.computed is True
    assert "monthly_spend" in card.features.answer


async def test_overfitting_calls_out_a_wide_train_vs_cv_gap(db_session, monkeypatch):
    # The other side of the threshold: scoring far better on rows it trained on than on
    # held-out ones is the memorising case, and the copy must say so.
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(cv_variation=_CV_STATS_OVERFIT),
        report=_report_with_diagnostics(),
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.overfitting is not None and card.overfitting.computed is True
    assert "has memorised" in card.overfitting.answer
    assert "0.99" in card.overfitting.answer


async def test_optional_answers_are_none_without_data(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(cv_variation=None),  # no per-fold data
        report=_REPORT,  # no feature ranking / learning curve
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.cv_variation is None
    assert card.overfitting is None
    # features stays the LLM-narrated answer when no ranking was captured.
    assert card.features.computed is False


async def test_overfitting_only_for_selected_candidate(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(is_selected=False),  # a non-winning row
        report=_report_with_diagnostics(),
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    # The learning curve is the winner's; a non-selected candidate gets no overfitting line.
    assert card.overfitting is None


async def test_review_sections_group_present_answers(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(cv_variation=_CV_STATS),
        report=_report_with_diagnostics(),
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    assert card.review_sections is not None
    keys = [s.key for s in card.review_sections]
    # All six buckets present when every answer exists.
    assert keys == [
        "baseline_vs_simple", "unseen_data", "mistakes",
        "by_class", "learned_and_robustness", "usefulness",
    ]
    unseen = next(s for s in card.review_sections if s.key == "unseen_data")
    assert unseen.answer_keys == ["generalization", "cv_variation"]


async def test_review_sections_drop_missing_optional_answers(db_session, monkeypatch):
    monkeypatch.setattr(
        model_card_service, "structured_model", lambda schema: _FakeStructured(_fake_card())
    )
    sid = await _seed(db_session)

    card = await model_card_service.build_model_card(
        db_session,
        candidate=_candidate_row(cv_variation=None),
        report=_REPORT,  # no learning curve -> no overfitting
        plan=_plan_row(),
        domain=None,
        study_session_id=sid,
        model_run_id="modelrun_x",
    )
    unseen = next(s for s in card.review_sections if s.key == "unseen_data")
    # cv_variation is None, so the "unseen data" bucket shows only generalization.
    assert unseen.answer_keys == ["generalization"]
    learned = next(s for s in card.review_sections if s.key == "learned_and_robustness")
    assert "overfitting" not in learned.answer_keys
