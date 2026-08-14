"""Unit tests for the Run-stage facts block fed to the chat assistant.

``facts_prompt`` is pure and synchronous, so these drive it with plain ORM rows built
off-session rather than through the DB. The cv_variation branches in particular have
several paths — metric matching or not, gap present or not, no cross-validation at all —
that are far cheaper to cover here than through run fixtures, and getting them wrong is
exactly how the assistant ends up describing the wrong quantity.

The DB-backed path (``prefetch_facts`` and the wiring into the chat turn list) is covered
in test_assistant_chat.py.
"""

from __future__ import annotations

from datetime import UTC, datetime

from app.models.model_run import CandidateResult, ModelReport, ModelRun
from app.services.model_card_service import OVERFIT_GAP_THRESHOLD
from app.services.run_results_context import facts_prompt

_HEADERS = [
    "Run stage — latest run (ModelRun):",
    "Run stage — verified results (ModelReport):",
    "Run stage — all models tried (CandidateResult):",
    "Run stage — generalisation check on the selected model (CandidateResult.cv_variation):",
]


def _run(status: str = "completed", **kwargs) -> ModelRun:
    return ModelRun(
        id="modelrun_test",
        experiment_plan_id="plan_1",
        dataset_id="ds_1",
        study_session_id="sess_1",
        status=status,
        created_at=datetime(2026, 8, 11, 9, 14, 2, tzinfo=UTC),
        **kwargs,
    )


def _report(**kwargs) -> ModelReport:
    defaults = dict(
        id="modelreport_test",
        model_run_id="modelrun_test",
        selected_model_id="ensemble",
        selected_model_label="Random Forest",
        primary_metric_name="f1",
        primary_metric_value=0.842,
        baseline_metric_value=0.611,
    )
    return ModelReport(**{**defaults, **kwargs})


def _candidate(**kwargs) -> CandidateResult:
    defaults = dict(
        id="candidate_test",
        model_run_id="modelrun_test",
        model_id="ensemble",
        model_label="Random Forest",
        weka_class="weka.classifiers.trees.RandomForest",
        primary_metric_value=0.842,
        is_selected=True,
        is_baseline=False,
        failed=False,
    )
    return CandidateResult(**{**defaults, **kwargs})


def _cv(**kwargs) -> dict:
    return {
        "metric": "accuracy",
        "folds": 10,
        "scores": [0.86, 0.88],
        "mean": 0.871,
        "std": 0.021,
        "min": 0.833,
        "max": 0.902,
        "trainMean": 0.994,
        "gap": 0.123,
        **kwargs,
    }


def test_facts_prompt_renders_every_section_when_empty() -> None:
    """A totally empty dict must render, not raise: the renderer is total over a partial
    dict (facts.get, never facts[]), and every section states why it is empty."""
    out = facts_prompt({})
    for header in _HEADERS:
        assert header in out
    assert "has not started a model run yet" in out
    assert "No results exist yet, because no run has been started." in out
    assert "No models have been trained yet." in out


def test_completed_run_renders_headline_and_flags() -> None:
    report = _report(limitations=["Small sample size."], warnings=["Rare class is thin."])
    candidates = [
        _candidate(rank=1),
        _candidate(
            id="c2", model_id="interpretable_tree", model_label="Decision Tree",
            primary_metric_value=0.795, rank=2, is_selected=False,
        ),
        _candidate(
            id="c3", model_id="baseline", model_label="Majority Class",
            primary_metric_value=0.611, rank=3, is_selected=False, is_baseline=True,
        ),
    ]
    out = facts_prompt({"run": _run(), "report": report, "candidates": candidates})

    assert "- Selected model: Random Forest (id: ensemble)" in out
    assert "- Primary metric: f1 = 0.842" in out
    assert "- Baseline f1 (the simple comparison model): 0.611" in out
    assert "- Known limitations: Small sample size." in out
    assert "- Warnings from the run: Rare class is thin." in out
    # Flags and order.
    assert "- 1. Random Forest (ensemble) — f1 0.842 [selected]" in out
    assert "- 3. Majority Class (baseline) — f1 0.611 [baseline]" in out
    assert out.index("Decision Tree") < out.index("Majority Class")


def test_failed_candidate_renders_error_and_never_a_score() -> None:
    """primary_metric_value is None exactly for failed candidates; a coerced 0.0 would
    read as 'scored zero' rather than 'did not finish'."""
    candidates = [
        _candidate(rank=1),
        _candidate(
            id="c2", model_id="linear_model", model_label="Logistic Regression",
            primary_metric_value=None, rank=None, is_selected=False,
            failed=True, error="Illegal options: -num-slots",
        ),
    ]
    out = facts_prompt({"run": _run(), "report": _report(), "candidates": candidates})

    assert "- (unranked) Logistic Regression (linear_model) — FAILED: Illegal options: -num-slots" in out
    assert "Logistic Regression (linear_model) — f1" not in out
    assert "0.0" not in out


def test_cv_warns_when_fold_metric_differs_from_primary() -> None:
    """The load-bearing case: fold scores are accuracy/RMSE fixed by the WEKA service, so
    on an f1 run the gap is a different quantity from the headline."""
    out = facts_prompt({
        "run": _run(),
        "report": _report(primary_metric_name="f1"),
        "candidates": [_candidate(cv_variation=_cv(metric="accuracy"))],
    })
    assert "NOT the same quantity as the primary metric above (f1)" in out
    assert "measured in accuracy" in out
    assert "- Fold metric: accuracy" in out
    assert "- Cross-validated accuracy across 10 folds: mean 0.871, sd 0.021, range 0.833–0.902" in out


def test_cv_states_agreement_when_metrics_match() -> None:
    """The paired negative. An unconditional mismatch warning would be false here, and
    the assistant would dutifully repeat it."""
    out = facts_prompt({
        "run": _run(),
        "report": _report(primary_metric_name="accuracy", primary_metric_value=0.871),
        "candidates": [_candidate(cv_variation=_cv(metric="accuracy"))],
    })
    assert "NOT the same quantity" not in out
    assert "the same metric as the headline score above" in out


def test_cv_omits_gap_verdict_when_gap_missing() -> None:
    """Older runs predate trainMean/gap. Never judge against a threshold with no gap."""
    stats = _cv()
    del stats["trainMean"]
    del stats["gap"]
    out = facts_prompt({
        "run": _run(), "report": _report(), "candidates": [_candidate(cv_variation=stats)],
    })
    assert "not recorded for this run" in out
    assert "that line" not in out
    assert "Train-minus-held-out gap" not in out


def test_cv_threshold_sentence_comes_from_the_shared_constant() -> None:
    """Chat and the Model Card must not disagree on a boundary run for the same model, so
    the threshold is imported rather than restated — and `>=` matches
    model_card_service._computed_overfitting exactly."""
    over = facts_prompt({
        "run": _run(), "report": _report(),
        "candidates": [_candidate(cv_variation=_cv(gap=OVERFIT_GAP_THRESHOLD))],
    })
    assert f"a gap of {OVERFIT_GAP_THRESHOLD} or more" in over
    assert "is over that line" in over

    under = facts_prompt({
        "run": _run(), "report": _report(),
        "candidates": [_candidate(cv_variation=_cv(gap=OVERFIT_GAP_THRESHOLD - 0.01))],
    })
    assert "is under that line" in under


def test_no_cv_variation_says_split_not_cross_validation() -> None:
    out = facts_prompt({
        "run": _run(), "report": _report(), "candidates": [_candidate(cv_variation=None)],
    })
    assert "train/test split rather than cross-validation" in out


def test_generalization_falls_back_to_selected_model_id() -> None:
    """If a partial write leaves every is_selected unset, the section must still render
    rather than silently vanishing."""
    out = facts_prompt({
        "run": _run(),
        "report": _report(selected_model_id="ensemble"),
        "candidates": [_candidate(is_selected=False, cv_variation=_cv())],
    })
    assert "- Fold metric: accuracy" in out


def test_in_progress_run_forbids_describing_performance() -> None:
    out = facts_prompt({
        "run": _run(status="training_candidates", stage="training_candidates"),
        "report": None,
        "candidates": [],
    })
    assert "- Status: training_candidates (still running now)" in out
    assert "- Current step: training_candidates" in out
    assert "still in progress. Do not describe any model's performance" in out


def test_queued_run_says_not_picked_up() -> None:
    out = facts_prompt({"run": _run(status="queued"), "report": None, "candidates": []})
    assert "not been picked up by a worker yet" in out


def test_unknown_future_status_degrades_to_in_progress() -> None:
    """status is a bare String, not an enum. A status added to the executor later must
    render as an accurate sentence rather than falling through unhandled."""
    out = facts_prompt({
        "run": _run(status="some_future_stage", stage="some_future_stage"),
        "report": None, "candidates": [],
    })
    assert "- Status: some_future_stage (still running now)" in out
    assert "still in progress" in out


def test_failed_run_reports_error_and_no_results() -> None:
    out = facts_prompt({
        "run": _run(
            status="failed", stage="training_candidates",
            error_code="NO_MODEL", error_message="No classifier was produced.",
        ),
        "report": None,
        "candidates": [],
    })
    assert "- Status: failed" in out
    assert "- Failed at step: training_candidates" in out
    assert "- Error code: NO_MODEL" in out
    assert "- Error message: No classifier was produced." in out
    assert "this run failed" in out
    assert "do not describe model performance" in out


def test_cancelled_run_says_cancelled() -> None:
    out = facts_prompt({"run": _run(status="cancelled"), "report": None, "candidates": []})
    assert "- Status: cancelled" in out
    assert "the participant cancelled this run" in out
    assert "Error code" not in out


def test_privacy_excluded_fields_are_never_rendered() -> None:
    """The assistant's grounding promise is that it sees no raw rows. residual_points is
    a sampled cloud of actual/predicted target values — the closest thing to raw data on
    these rows — and the report's chart blobs are the Run page's job, not chat's. This is
    the test that catches a future contributor helpfully adding them back."""
    sentinel = "SENTINEL_MUST_NOT_APPEAR"
    report = _report(
        feature_ranking=[{"attribute": sentinel, "merit": 0.31, "index": 0}],
        learning_curve=[{"fraction": 0.5, "trainSize": 40, "metric": sentinel}],
        confusion_matrix=[[41, 3], [7, 29]],
        diagnostics={"thresholdCurve": sentinel},
        feature_attention={"features": [sentinel]},
        residual_summary={"note": sentinel},
        class_distribution={sentinel: 44},
    )
    candidate = _candidate(
        cv_variation=_cv(),
        residual_points=[{"actual": 1.0, "predicted": 0.9, "note": sentinel}],
        residual_summary={"note": sentinel},
        model_card={"answer": sentinel},
        raw_evaluation={"classLabels": [sentinel]},
    )
    out = facts_prompt({"run": _run(), "report": report, "candidates": [candidate]})

    assert sentinel not in out
    assert "41" not in out  # confusion matrix counts
