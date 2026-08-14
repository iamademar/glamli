"""Deterministic executor tests (master §5.5, plan 09).

Pure unit tests: a FakeWeka records every tool call and returns realistic WEKA
responses, so the whole pipeline runs with no live weka-mcp and no DB. They lock the
executor's invariants: fixed metric, failures recorded not hidden, only approved
classes run, no dataset deletion, deterministic selection, and the named-state order.
"""

from __future__ import annotations

import asyncio

import pytest
from glamli_contracts import ExperimentPlan

from app.agents import model_registry
from app.config import settings
from app.services import executor


def _plan(**overrides) -> ExperimentPlan:
    base = dict(
        task_type="classification",
        target_column="churned",
        # Default to no exclusions so filter-order tests below assert only the chain they
        # care about; the exclusion → Remove-filter behaviour has its own dedicated tests.
        excluded_columns=[],
        preprocessing_steps=[],
        preprocessing_rationale=[],
        candidate_model_ids=["baseline", "interpretable_tree", "ensemble"],
        model_presets=[],
        evaluation_method="cross_validation",
        primary_metric="accuracy",
        secondary_metrics=["kappa"],
        rationale="test",
        limitations=["small minority class"],
        requires_user_confirmation=True,
    )
    base.update(overrides)
    return ExperimentPlan(**base)


class FakeWeka:
    """Records tool calls and returns per-model evaluate responses.

    ``accuracies`` maps a WEKA class name to the accuracy that model should score, so a
    test can pin which candidate wins. ``fail_train`` / ``fail_eval`` are sets of WEKA
    class names whose train/evaluate calls raise.
    """

    def __init__(self, accuracies, *, fail_train=(), fail_eval=(), nominal=True):
        self.accuracies = accuracies
        self.fail_train = set(fail_train)
        self.fail_eval = set(fail_eval)
        self.nominal = nominal
        self.calls: list[tuple[str, dict]] = []
        self._model_to_class: dict[str, str] = {}

    async def __call__(self, name: str, args: dict) -> dict:
        self.calls.append((name, args))
        if name == "weka_transform":
            return {"outputName": args["outputName"]}
        if name == "weka_train":
            cls = args["algorithm"]
            self._model_to_class[args["modelName"]] = cls
            if cls in self.fail_train:
                raise RuntimeError(f"train boom for {cls}")
            return {"modelName": args["modelName"], "algorithm": cls, "trainingTimeMs": 5}
        if name == "weka_evaluate":
            cls = self._model_to_class[args["model"]]
            if cls in self.fail_eval:
                raise RuntimeError(f"eval boom for {cls}")
            acc = self.accuracies[cls]
            # foldStats is echoed only when the caller opts in (perFold), mirroring the
            # WEKA service — lets a test assert the per-fold spread was requested + captured.
            fold_stats = (
                {
                    "metric": "accuracy" if self.nominal else "rmse",
                    "folds": 10,
                    "scores": [acc, acc, acc],
                    "mean": acc,
                    "std": 0.0,
                    "min": acc,
                    "max": acc,
                }
                if args.get("perFold")
                else None
            )
            if self.nominal:
                return {
                    "accuracy": acc,
                    "kappa": acc - 0.1,
                    "weightedFMeasure": acc - 0.05,
                    "confusionMatrix": [[50, 5], [4, 41]],
                    "classLabels": ["no", "yes"],
                    "method": args.get("method"),
                    "foldStats": fold_stats,
                }
            # correlation varies inversely with the error so a higher-is-better
            # metric picks the opposite model to rmse's lowest-is-best.
            return {
                "accuracy": 0.0,
                "rmse": acc,
                "mae": acc,
                "correlationCoefficient": round(1.0 / (1.0 + acc), 4),
                "method": args.get("method"),
                "foldStats": fold_stats,
            }
        if name == "weka_diag_residuals":
            return {"diag": name, "points": [{"index": 0, "actual": 1.0, "predicted": 0.9, "residual": 0.1}]}
        if name.startswith("weka_diag_"):
            return {"diag": name, "auc": 0.9, "points": []}
        if name == "weka_attribute_selection":
            return {"ranking": [{"index": 1, "attribute": "col1", "merit": 0.3}]}
        if name == "weka_learning_curve":
            return {"curve": [{"fraction": 1.0, "trainSize": 100, "metric": 0.8}]}
        if name == "weka_histogram":
            # Classification §05 attention: per-bin class counts (numeric bins here).
            return {
                "attribute": args["attribute"],
                "type": "numeric",
                "classLabels": ["no", "yes"],
                "bins": [
                    {"lo": 0.0, "hi": 10.0, "count": 8, "byClass": {"no": 7, "yes": 1}},
                    {"lo": 10.0, "hi": 20.0, "count": 4, "byClass": {"no": 1, "yes": 3}},
                ],
            }
        if name == "weka_attribute_target_stats":
            # Regression §05 attention: per-bin target mean/IQR + overall mean + η².
            return {
                "attribute": args["attribute"],
                "type": "numeric",
                "target": "monthly_spend",
                "targetMean": 100.0,
                "spreadShare": 0.42,
                "bins": [
                    {"lo": 0.0, "hi": 10.0, "count": 8, "targetMean": 80.0, "q1": 70.0, "q3": 90.0},
                    {"lo": 10.0, "hi": 20.0, "count": 4, "targetMean": 140.0, "q1": 120.0, "q3": 160.0},
                ],
            }
        raise AssertionError(f"unexpected tool {name}")


def _progress_recorder():
    states: list[str] = []

    async def on_progress(status: str, stage: str) -> None:
        assert status == stage
        states.append(status)

    return states, on_progress


ZERO_R = "weka.classifiers.rules.ZeroR"
J48 = "weka.classifiers.trees.J48"
RF = "weka.classifiers.trees.RandomForest"

# Default dataset schema used by the tests. ``churned`` (the plan's target) is nominal
# and sits FIRST so a passing test also proves the executor resolves a non-last target to
# the right class index (index 0), not WEKA's last-attribute default.
DEFAULT_ATTRS = [
    {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
    {"name": "customer_id", "type": "numeric"},
    {"name": "monthly_spend", "type": "numeric"},
]


async def _run(plan, fake, **kw):
    states, on_progress = _progress_recorder()
    kw.setdefault("dataset_attributes", DEFAULT_ATTRS)
    report, candidates = await executor.run_experiment(
        plan,
        weka_dataset="session_x_dataset_001",
        run_id="r1",
        call_tool=fake,
        on_progress=on_progress,
        **kw,
    )
    return report, candidates, states


async def test_happy_path_selects_best_by_primary_metric():
    fake = FakeWeka({ZERO_R: 0.60, J48: 0.82, RF: 0.88})
    report, candidates, states = await _run(_plan(), fake)

    # Ensemble (RF) has the highest accuracy → selected; baseline metric is ZeroR's.
    assert report.selected_model_id == "ensemble"
    assert report.selected_model_label == "Random forest"
    assert report.primary_metric_name == "accuracy"
    assert report.primary_metric_value == 0.88
    assert report.baseline_metric_value == 0.60
    # Every evaluated candidate is in the report, secondary metric captured.
    assert {c.model_id for c in report.candidate_results} == {"baseline", "interpretable_tree", "ensemble"}
    assert report.candidate_results[0].secondary_metrics.get("kappa") is not None
    # Confusion matrix + class distribution derived from the selected model's eval.
    assert report.confusion_matrix == [[50, 5], [4, 41]]
    assert report.class_distribution == {"no": 55, "yes": 45}


async def test_named_states_are_emitted_in_order():
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    _, _, states = await _run(_plan(), fake)
    # The executor walks validating → … → running_diagnostics (worker owns terminals).
    assert states[0] == "validating"
    assert "preparing_data" in states
    assert "training_baseline" in states
    assert "training_candidates" in states
    assert states.index("evaluating") < states.index("selecting_model")
    assert states.index("selecting_model") < states.index("running_diagnostics")


async def test_cross_validation_requests_and_captures_per_fold_spread():
    # Review item 2 (CV variation): the executor asks weka_evaluate for perFold and
    # stores the returned foldStats on every evaluated candidate.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, candidates, _ = await _run(_plan(evaluation_method="cross_validation"), fake)
    eval_calls = [args for name, args in fake.calls if name == "weka_evaluate"]
    assert all(args.get("perFold") is True for args in eval_calls)
    evaluated = [c for c in candidates if not c.failed]
    assert evaluated and all(c.cv_variation is not None for c in evaluated)
    rf = next(c for c in candidates if c.model_id == "ensemble")
    assert rf.cv_variation["metric"] == "accuracy"
    assert len(rf.cv_variation["scores"]) == 3
    # The contract candidate rows carry it through too.
    assert all(c.cv_variation is not None for c in report.candidate_results)


async def test_percentage_split_does_not_request_per_fold():
    # perFold is a cross-validation-only concept; a split run must not ask for it.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    _, candidates, _ = await _run(_plan(evaluation_method="percentage_split"), fake)
    eval_calls = [args for name, args in fake.calls if name == "weka_evaluate"]
    assert all(not args.get("perFold") for args in eval_calls)
    assert all(c.cv_variation is None for c in candidates if not c.failed)


async def test_classification_run_captures_review_diagnostics():
    # Review items 5 (feature ranking) and 6 (winner threshold/PR/calibration curves) are
    # captured onto the report, not discarded.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, _, _ = await _run(_plan(), fake)
    assert report.feature_ranking == [{"index": 1, "attribute": "col1", "merit": 0.3}]
    assert report.diagnostics is not None
    assert set(report.diagnostics) == {"thresholdCurve", "prCurve", "calibration"}
    # feature ranking is computed once per run, not per candidate.
    assert sum(1 for name, _ in fake.calls if name == "weka_attribute_selection") == 1


async def test_run_does_not_compute_a_learning_curve():
    # The overfitting signal now comes from the per-fold train-vs-CV gap (cv_variation),
    # so the executor no longer spends 4 fractions x k-fold CV on the winner. The report
    # field stays on the contract for rows written before that change.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, _, _ = await _run(_plan(), fake)
    assert report.learning_curve is None
    assert not any(name == "weka_learning_curve" for name, _ in fake.calls)


async def test_classification_run_captures_feature_attention():
    # §05 redesign: per top-ranked column, weka_histogram(groupBy:class) is turned into
    # per-bin focus-class rates. The focus class is the rarest (from class_distribution).
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, _, _ = await _run(_plan(), fake)

    fa = report.feature_attention
    assert fa is not None
    assert fa.task_type == "classification"
    assert fa.class_labels == ["no", "yes"]
    # class_distribution is {"no": 55, "yes": 45} → "yes" is the rarest → focus class.
    assert fa.focus_class == "yes"
    assert fa.base_rates == {"no": round(55 / 100, 4), "yes": round(45 / 100, 4)}
    # One feature (the single ranked column), with per-bin rates derived from byClass/count.
    assert len(fa.features) == 1
    feature = fa.features[0]
    assert feature.attribute == "col1"
    assert feature.merit == 0.3
    assert feature.spread_share is None
    assert [b.kind for b in feature.bins] == ["numeric", "numeric"]
    assert feature.bins[0].rates == {"no": round(7 / 8, 4), "yes": round(1 / 8, 4)}
    assert feature.bins[1].rates == {"no": round(1 / 4, 4), "yes": round(3 / 4, 4)}
    # One histogram call per ranked feature, grouped by class.
    hist_calls = [args for name, args in fake.calls if name == "weka_histogram"]
    assert len(hist_calls) == 1
    assert hist_calls[0]["groupBy"] == "class"


async def test_feature_attention_calls_weka_sequentially_not_concurrently():
    # Guard against the shared-session telemetry bug: the worker records every WEKA call as
    # a tool_calls row on ONE DB session, so the attention histograms MUST run sequentially.
    # This fake fails if a second attention call starts before the first returns.
    class SerialGuardWeka(FakeWeka):
        def __init__(self, *a, **kw):
            super().__init__(*a, **kw)
            self.in_flight = 0
            self.max_in_flight = 0

        async def __call__(self, name: str, args: dict) -> dict:
            if name in ("weka_histogram", "weka_attribute_target_stats"):
                self.in_flight += 1
                self.max_in_flight = max(self.max_in_flight, self.in_flight)
                try:
                    # Yield control so any concurrently-scheduled call would interleave here.
                    await asyncio.sleep(0)
                    return await super().__call__(name, args)
                finally:
                    self.in_flight -= 1
            return await super().__call__(name, args)

    # A ranking with several columns so there is more than one attention call to overlap.
    class MultiRankWeka(SerialGuardWeka):
        async def __call__(self, name: str, args: dict) -> dict:
            if name == "weka_attribute_selection":
                return {
                    "ranking": [
                        {"index": 1, "attribute": "col1", "merit": 0.3},
                        {"index": 2, "attribute": "col2", "merit": 0.2},
                        {"index": 3, "attribute": "col3", "merit": 0.1},
                    ]
                }
            return await super().__call__(name, args)

    fake = MultiRankWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, _, _ = await _run(_plan(), fake)
    # Three features derived, and never two attention calls in flight at once.
    assert report.feature_attention is not None
    assert len(report.feature_attention.features) == 3
    assert fake.max_in_flight == 1


async def test_regression_run_captures_feature_attention():
    # §05 redesign for regression: per top-ranked column, weka_attribute_target_stats gives
    # per-bin target mean/IQR + the overall mean + the variance share ("% of the spread").
    fake = FakeWeka(
        {ZERO_R: 5.0, RF: 2.0, "weka.classifiers.functions.LinearRegression": 3.0}, nominal=False
    )
    plan = _plan(
        task_type="regression",
        primary_metric="rmse",
        candidate_model_ids=["baseline", "linear_model", "ensemble"],
        secondary_metrics=[],
    )
    report, _, _ = await _run(plan, fake)

    fa = report.feature_attention
    assert fa is not None
    assert fa.task_type == "regression"
    assert fa.target_mean == 100.0
    assert fa.class_labels is None and fa.base_rates is None
    feature = fa.features[0]
    assert feature.attribute == "col1"
    assert feature.merit is None
    assert feature.spread_share == 0.42
    assert feature.bins[0].target_mean == 80.0
    assert feature.bins[0].target_iqr == [70.0, 90.0]
    assert feature.bins[1].target_mean == 140.0
    # Regression uses the target-stats tool, never the class histogram.
    assert any(name == "weka_attribute_target_stats" for name, _ in fake.calls)
    assert not any(name == "weka_histogram" for name, _ in fake.calls)


async def test_review_diagnostics_are_best_effort():
    # A failing feature-ranking / learning-curve / curve call must never fail the run —
    # the affected report field is simply left None.
    class NoDiagWeka(FakeWeka):
        async def __call__(self, name: str, args: dict) -> dict:
            if name in ("weka_attribute_selection", "weka_learning_curve") or name.startswith(
                "weka_diag_"
            ):
                raise RuntimeError(f"{name} boom")
            return await super().__call__(name, args)

    fake = NoDiagWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, _, _ = await _run(_plan(), fake)
    assert report.selected_model_id == "ensemble"  # run still succeeds
    assert report.feature_ranking is None
    assert report.learning_curve is None
    assert report.diagnostics is None
    # No ranking → nothing to expand → feature_attention is None too.
    assert report.feature_attention is None


async def test_feature_attention_degrades_when_histogram_fails():
    # Ranking succeeds, but the per-feature histogram call fails: the run still succeeds
    # and feature_attention is left None (best-effort), while feature_ranking survives.
    class NoHistWeka(FakeWeka):
        async def __call__(self, name: str, args: dict) -> dict:
            if name == "weka_histogram":
                raise RuntimeError("histogram boom")
            return await super().__call__(name, args)

    fake = NoHistWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    report, _, _ = await _run(_plan(), fake)
    assert report.selected_model_id == "ensemble"
    assert report.feature_ranking is not None  # ranking is unaffected
    assert report.feature_attention is None  # attention degraded cleanly


async def test_evaluation_args_default_to_the_module_defaults():
    # No evaluation_params passed → the executor falls back to its own module defaults,
    # which must stay in lockstep with experiment_plan_service.DEFAULT_* (a plan row with
    # NULL columns is resolved by one or the other depending on the caller).
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(evaluation_method="cross_validation"), fake)
    eval_calls = [args for name, args in fake.calls if name == "weka_evaluate"]
    assert eval_calls
    for args in eval_calls:
        assert args["method"] == "cross_validation"
        assert args["folds"] == executor._DEFAULT_CV_FOLDS == 5
        assert args["seed"] == 42


def test_executor_defaults_match_the_plan_service_defaults():
    # The executor deliberately duplicates these rather than importing the service layer
    # (see the comment on _DEFAULT_CV_FOLDS). Guard the duplication: if they drift, a
    # legacy plan row evaluates differently depending on which layer filled the blank.
    from app.services import experiment_plan_service

    assert executor._DEFAULT_CV_FOLDS == experiment_plan_service.DEFAULT_CV_FOLDS
    assert executor._DEFAULT_SPLIT_SEED == experiment_plan_service.DEFAULT_SPLIT_SEED
    assert (
        executor._DEFAULT_SPLIT_TRAIN_PERCENT
        == experiment_plan_service.DEFAULT_SPLIT_TRAIN_PERCENT
    )
    assert (
        executor._DEFAULT_SPLIT_PRESERVE_ORDER
        == experiment_plan_service.DEFAULT_SPLIT_PRESERVE_ORDER
    )


async def test_evaluation_params_cross_validation_are_passed_through():
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    # Deliberately not the default fold count, so a regression that ignores the passed
    # params and falls back to the module default fails this test.
    params = executor.EvaluationParams(cv_folds=7, split_seed=7)
    await _run(
        _plan(evaluation_method="cross_validation"), fake, evaluation_params=params
    )
    eval_calls = [args for name, args in fake.calls if name == "weka_evaluate"]
    assert eval_calls
    for args in eval_calls:
        assert args["method"] == "cross_validation"
        assert args["folds"] == 7
        assert args["seed"] == 7
        assert "trainPercent" not in args
        assert "preserveOrder" not in args


async def test_evaluation_params_percentage_split_are_passed_through():
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    params = executor.EvaluationParams(
        split_seed=99, split_train_percent=80.0, split_preserve_order=True
    )
    await _run(
        _plan(evaluation_method="percentage_split"), fake, evaluation_params=params
    )
    eval_calls = [args for name, args in fake.calls if name == "weka_evaluate"]
    assert eval_calls
    for args in eval_calls:
        assert args["method"] == "percentage_split"
        assert args["trainPercent"] == 80.0
        assert args["seed"] == 99
        assert args["preserveOrder"] is True
        assert "folds" not in args


async def test_failed_candidate_is_recorded_not_hidden():
    # J48 fails to train; the run still succeeds on the others, and the failure is
    # captured on the candidate (master §5.5).
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.9, RF: 0.75}, fail_train={J48})
    report, candidates, _ = await _run(_plan(), fake)

    tree = next(c for c in candidates if c.model_id == "interpretable_tree")
    assert tree.failed and "train" in (tree.error or "")
    # A failed candidate is not offered as a result, and the winner is the best of the
    # models that actually ran (RF at 0.75, not the phantom J48 0.9).
    assert report.selected_model_id == "ensemble"
    assert any("Decision tree" in w for w in report.warnings)


async def test_lower_is_better_metric_selects_minimum():
    # Regression with rmse: the smallest error wins.
    fake = FakeWeka({ZERO_R: 5.0, RF: 2.0, "weka.classifiers.functions.LinearRegression": 3.0}, nominal=False)
    plan = _plan(
        task_type="regression",
        primary_metric="rmse",
        candidate_model_ids=["baseline", "linear_model", "ensemble"],
        secondary_metrics=[],
        preprocessing_steps=[],
    )
    report, _, states = await _run(plan, fake)
    assert report.selected_model_id == "ensemble"
    assert report.primary_metric_value == 2.0
    # Regression runs the residuals diagnostic, not the curve diagnostics.
    assert any(name == "weka_diag_residuals" for name, _ in fake.calls)


async def test_residual_summary_computed_for_every_non_baseline_regression_candidate():
    # Model Card feature: every non-baseline evaluated candidate gets its own residual
    # summary (not just the winner), so the leaderboard's per-model card can answer
    # "where is it wrong" for any row, not only the selected model.
    fake = FakeWeka(
        {ZERO_R: 5.0, RF: 2.0, "weka.classifiers.functions.LinearRegression": 3.0}, nominal=False
    )
    plan = _plan(
        task_type="regression",
        primary_metric="rmse",
        candidate_model_ids=["baseline", "linear_model", "ensemble"],
        secondary_metrics=[],
        preprocessing_steps=[],
    )
    _, candidates, _ = await _run(plan, fake)

    baseline = next(c for c in candidates if c.is_baseline)
    linear = next(c for c in candidates if c.model_id == "linear_model")
    ensemble = next(c for c in candidates if c.model_id == "ensemble")

    # The baseline (ZeroR) is skipped entirely — no diagnostic call, no residual data.
    assert baseline.residual_summary is None
    assert baseline.residual_points is None
    # Both non-baseline candidates get their own residual summary from their own call,
    # and the sampled point cloud is surfaced separately for the error plot (item 3).
    assert linear.residual_summary["diag"] == "weka_diag_residuals"
    assert ensemble.residual_summary["diag"] == "weka_diag_residuals"
    assert linear.residual_points == [
        {"index": 0, "actual": 1.0, "predicted": 0.9, "residual": 0.1}
    ]
    assert ensemble.residual_points is not None

    residual_calls = [args for name, args in fake.calls if name == "weka_diag_residuals"]
    assert len(residual_calls) == 2  # one per non-baseline candidate, never the baseline
    called_models = {c["model"] for c in residual_calls}
    assert called_models == {linear.weka_model_name, ensemble.weka_model_name}


async def test_residual_diagnostic_failure_is_independent_per_candidate():
    # A residual-diagnostic failure on one candidate must not affect another's — each
    # call is independent and best-effort (mirrors the executor's existing policy).
    class FlakyWeka(FakeWeka):
        async def __call__(self, name: str, args: dict) -> dict:
            if name == "weka_diag_residuals" and "linear_model" in args["model"]:
                raise RuntimeError("residuals boom")
            return await super().__call__(name, args)

    fake = FlakyWeka(
        {ZERO_R: 5.0, RF: 2.0, "weka.classifiers.functions.LinearRegression": 3.0}, nominal=False
    )
    plan = _plan(
        task_type="regression",
        primary_metric="rmse",
        candidate_model_ids=["baseline", "linear_model", "ensemble"],
        secondary_metrics=[],
        preprocessing_steps=[],
    )
    _, candidates, _ = await _run(plan, fake)

    linear = next(c for c in candidates if c.model_id == "linear_model")
    ensemble = next(c for c in candidates if c.model_id == "ensemble")
    assert linear.residual_summary is None  # swallowed, run still completes
    assert ensemble.residual_summary["diag"] == "weka_diag_residuals"  # unaffected


async def test_class_distribution_available_for_every_candidate():
    # Confusion matrix / class labels come free on every candidate's own evaluation
    # response (no new WEKA calls needed) — locking this in protects the Model Card
    # service's assumption that per-candidate diagnostics aren't winner-only.
    fake = FakeWeka({ZERO_R: 0.60, J48: 0.82, RF: 0.88})
    _, candidates, _ = await _run(_plan(), fake)
    evaluated = [c for c in candidates if not c.failed]
    assert len(evaluated) == 3
    for c in evaluated:
        assert c.evaluation is not None
        assert c.evaluation.get("confusionMatrix") == [[50, 5], [4, 41]]
        assert c.evaluation.get("classLabels") == ["no", "yes"]


async def test_correlation_metric_reads_weka_correlation_field():
    # `correlation` is higher-is-better and reads WEKA's correlationCoefficient; the
    # model with the lowest error (highest correlation in the fake) wins.
    fake = FakeWeka(
        {ZERO_R: 5.0, RF: 2.0, "weka.classifiers.functions.LinearRegression": 3.0},
        nominal=False,
    )
    plan = _plan(
        task_type="regression",
        primary_metric="correlation",
        candidate_model_ids=["baseline", "linear_model", "ensemble"],
        secondary_metrics=[],
        preprocessing_steps=[],
    )
    report, _, _ = await _run(plan, fake)
    assert report.selected_model_id == "ensemble"
    assert report.primary_metric_name == "correlation"
    # 1/(1+2.0) = 0.3333 — the WEKA correlationCoefficient for the winner.
    assert report.primary_metric_value == round(1.0 / 3.0, 4)


async def test_baseline_is_added_when_plan_omits_it():
    fake = FakeWeka({ZERO_R: 0.6, RF: 0.9})
    plan = _plan(candidate_model_ids=["ensemble"], secondary_metrics=[])
    report, candidates, _ = await _run(plan, fake)
    # baseline was injected so the result stays interpretable (master §5.4).
    assert any(c.is_baseline for c in candidates)
    assert report.baseline_metric_value == 0.6


async def test_preprocessing_is_baked_into_the_model_not_pre_transformed():
    # Preprocessing is embedded in each model as a FilteredClassifier (via weka_train's
    # ``filters``), so the same transformation is reproduced at predict time on raw
    # inputs. No derived dataset is written; the original is trained on untouched.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    plan = _plan(preprocessing_steps=["impute_missing", "one_hot_encode"])
    await _run(plan, fake)

    # The pre-transform step is gone entirely.
    assert not any(name == "weka_transform" for name, _ in fake.calls)

    trains = [args for name, args in fake.calls if name == "weka_train"]
    # Every model trains on the untouched original dataset...
    assert all(t["dataset"] == "session_x_dataset_001" for t in trains)
    # ...and carries the approved filter chain, in plan order.
    expected_filters = [
        {"filter": "weka.filters.unsupervised.attribute.ReplaceMissingValues"},
        {"filter": "weka.filters.unsupervised.attribute.NominalToBinary"},
    ]
    assert all(t["filters"] == expected_filters for t in trains)


async def test_no_preprocessing_omits_the_filters_key():
    # With no steps, weka_train must not carry a ``filters`` key at all (a bare model).
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(preprocessing_steps=[]), fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all("filters" not in t for t in trains)


async def test_random_forest_is_trained_multithreaded():
    # RandomForest defaults to ONE execution slot, and cross-validation re-trains the model
    # per fold — so a 10-fold CV of a 100-tree forest is ~1000 sequential tree builds inside
    # one blocking request, which overran the fixed ~240s Container Apps ingress timeout and
    # reached participants as "weka-mcp HTTP 504 for tool 'weka_evaluate'".
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(), fake)
    rf = [args for name, args in fake.calls if name == "weka_train" and args["algorithm"] == RF]
    assert rf and all(
        t["options"] == ["-num-slots", str(settings.weka_execution_slots)] for t in rf
    )


async def test_single_threaded_classes_omit_the_options_key():
    # Only the classes that accept ``-num-slots`` get one. Everything else must carry no
    # ``options`` key at all (never an empty list) — same idiom as filters/classIndex.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(), fake)
    others = [
        args
        for name, args in fake.calls
        if name == "weka_train" and args["algorithm"] in (ZERO_R, J48)
    ]
    assert others and all("options" not in t for t in others)


def test_boosting_never_gets_num_slots():
    # Regression guard. AdaBoostM1 and AdditiveRegression REJECT ``-num-slots`` — WEKA
    # raises "Illegal options", which weka-api returns as HTTP 400 INVALID_ALGORITHM — so
    # listing them would fail every ``boosted_trees`` candidate on every run. They sit in the
    # same "ensemble" MODEL_FAMILIES bucket as RandomForest, which is exactly why the options
    # map is keyed by WEKA class and not by family or semantic id.
    for cls in ("weka.classifiers.meta.AdaBoostM1", "weka.classifiers.meta.AdditiveRegression"):
        assert model_registry.performance_options(cls) == []


def test_performance_options_are_execution_only():
    # The Model Card promises participants "Hyperparameters are always the library's
    # defaults — none were tuned". That stays true only while every option we send changes
    # how the model is BUILT, never what it LEARNS. ``-num-slots`` sets the thread count;
    # each tree is still grown from the same bootstrap sample with the same seed. A
    # behavioural flag (-I numTrees, -K numFeatures, -M minInstances) would silently make
    # that sentence a lie, so it fails here instead.
    for weka_class in model_registry.all_weka_classes():
        flags = [o for o in model_registry.performance_options(weka_class) if o.startswith("-")]
        assert set(flags) <= {"-num-slots"}, f"non-performance option sent to {weka_class}"


def test_weka_timeout_stays_under_the_container_apps_ingress_ceiling():
    # Azure Container Apps' ingress (Envoy) enforces a fixed, non-configurable ~240s request
    # timeout that answers with a bare HTTP 504 — it is not settable on the ingress resource
    # at any API version. If our own budget exceeds it, the gateway always kills the call
    # first, and a 504 arrives as a plain status with no error_code / recoverable /
    # allowed_recoveries, leaving the Recovery agent nothing to act on. Staying under it is
    # what keeps weka_mcp's graceful-timeout path reachable rather than dead code. Nothing
    # pinned this before, which is how it drifted to 300s.
    assert settings.weka_mcp_timeout_seconds < 240.0


async def test_type_override_filters_are_prepended_before_preprocessing():
    # A per-column type cast must run BEFORE preprocessing (e.g. numeric->nominal before
    # one-hot encoding), and — like preprocessing — is baked into the FilteredClassifier.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    override = [{"filter": "weka.filters.unsupervised.attribute.NumericToNominal",
                 "options": ["-R", "2"]}]
    plan = _plan(preprocessing_steps=["one_hot_encode"])
    await _run(plan, fake, override_filters=override)

    trains = [args for name, args in fake.calls if name == "weka_train"]
    expected = [
        {"filter": "weka.filters.unsupervised.attribute.NumericToNominal", "options": ["-R", "2"]},
        {"filter": "weka.filters.unsupervised.attribute.NominalToBinary"},
    ]
    assert trains and all(t["filters"] == expected for t in trains)


async def test_type_override_only_still_bakes_filters():
    # Overrides with no preprocessing steps still produce a filtered model.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    override = [{"filter": "weka.filters.unsupervised.attribute.StringToNominal",
                 "options": ["-R", "4"]}]
    await _run(_plan(preprocessing_steps=[]), fake, override_filters=override)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all(t["filters"] == override for t in trains)


async def test_excluded_columns_become_a_remove_filter_first_in_the_chain():
    # A user's excluded columns are dropped by a Remove filter that runs BEFORE any cast or
    # preprocessing (you can't one-hot a column you're about to delete), baked into the
    # FilteredClassifier so the drop holds inside CV and at predict time. ``customer_id`` is
    # index 2 in DEFAULT_ATTRS, so the range is 1-based "2".
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    override = [{"filter": "weka.filters.unsupervised.attribute.NumericToNominal",
                 "options": ["-R", "3"]}]
    plan = _plan(excluded_columns=["customer_id"], preprocessing_steps=["one_hot_encode"])
    await _run(plan, fake, override_filters=override)

    trains = [args for name, args in fake.calls if name == "weka_train"]
    expected = [
        {"filter": "weka.filters.unsupervised.attribute.Remove", "options": ["-R", "2"]},
        {"filter": "weka.filters.unsupervised.attribute.NumericToNominal", "options": ["-R", "3"]},
        {"filter": "weka.filters.unsupervised.attribute.NominalToBinary"},
    ]
    assert trains and all(t["filters"] == expected for t in trains)


async def test_multiple_excluded_columns_collapse_to_one_sorted_range():
    # Several exclusions collapse into a single Remove spec with a sorted, comma-joined
    # 1-based range. monthly_spend is index 3, customer_id index 2 → "2,3".
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    plan = _plan(excluded_columns=["monthly_spend", "customer_id"])
    await _run(plan, fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all(
        t["filters"] == [{"filter": "weka.filters.unsupervised.attribute.Remove",
                          "options": ["-R", "2,3"]}]
        for t in trains
    )


async def test_target_column_is_never_removed_even_if_excluded():
    # Excluding the target would delete the label the model trains against. The executor
    # skips it defensively (validation forbids it upstream), so a plan that names only the
    # target as excluded produces no filter at all.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    plan = _plan(excluded_columns=["churned"])
    await _run(plan, fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all("filters" not in t for t in trains)


async def test_unknown_excluded_column_is_skipped_not_fatal():
    # A stored excluded name that has drifted out of the schema must not fail the run
    # (validation ran at save time); it is simply skipped.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    plan = _plan(excluded_columns=["ghost_column"])
    await _run(plan, fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all("filters" not in t for t in trains)


async def test_unapproved_preprocessing_steps_warn_and_train_bare():
    # Steps that map to nothing approved are dropped with a report warning, and the
    # models train without filters rather than silently applying an arbitrary one.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    plan = _plan(preprocessing_steps=["drop_all_rows", "run_arbitrary_python"])
    report, _, _ = await _run(plan, fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert all("filters" not in t for t in trains)
    assert any("preprocessing could not be applied" in w for w in report.warnings)


async def test_unapproved_model_id_is_rejected_at_validating():
    fake = FakeWeka({ZERO_R: 0.6})
    # Build a plan with a bad id directly (bypasses save-time validation).
    bad = ExperimentPlan(
        task_type="classification",
        target_column="churned",
        excluded_columns=[],
        preprocessing_steps=[],
        preprocessing_rationale=[],
        candidate_model_ids=["baseline", "deep_neural_net"],
        model_presets=[],
        evaluation_method="cross_validation",
        primary_metric="accuracy",
        secondary_metrics=[],
        rationale="x",
        limitations=[],
        requires_user_confirmation=True,
    )
    with pytest.raises(executor.ExecutorError) as exc:
        await _run(bad, fake)
    assert exc.value.code == "UNAPPROVED_MODEL"


async def test_no_evaluable_model_raises():
    # Every model fails to train → the run cannot produce a report.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8}, fail_train={ZERO_R, J48, RF})
    with pytest.raises(executor.ExecutorError) as exc:
        await _run(_plan(), fake)
    assert exc.value.code == "NO_MODEL"


async def test_cancellation_stops_the_run():
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})

    async def cancelled() -> bool:
        return True

    with pytest.raises(executor.ExecutorError) as exc:
        await _run(_plan(), fake, is_cancelled=cancelled)
    assert exc.value.code == "CANCELLED"


async def test_no_weka_delete_tool_is_ever_called():
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(preprocessing_steps=["normalize"]), fake)
    called = {name for name, _ in fake.calls}
    assert not any("delete" in name for name in called)


async def test_class_index_is_passed_for_non_last_target():
    # ``churned`` is the FIRST attribute → the executor must train against index 0, not
    # WEKA's silent last-attribute default. This is the core regression test for the bug
    # where a non-last target was ignored.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(target_column="churned"), fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all(t["classIndex"] == 0 for t in trains)


async def test_class_index_is_explicit_even_for_last_target():
    # Even when the target happens to be the last column, the index is sent explicitly
    # rather than relying on WEKA's default — so behaviour never depends on column order.
    attrs = [
        {"name": "customer_id", "type": "numeric"},
        {"name": "monthly_spend", "type": "numeric"},
        {"name": "churned", "type": "nominal", "values": ["yes", "no"]},
    ]
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(target_column="churned"), fake, dataset_attributes=attrs)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all(t["classIndex"] == 2 for t in trains)


async def test_missing_target_raises_target_not_found():
    # A target that isn't in the dataset's attributes fails hard in validating, before
    # any model is trained — retrying would only reproduce it.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    with pytest.raises(executor.ExecutorError) as exc:
        await _run(_plan(target_column="not_a_column"), fake)
    assert exc.value.code == "TARGET_NOT_FOUND"
    assert not any(name == "weka_train" for name, _ in fake.calls)


async def test_empty_target_omits_class_index():
    # A legacy plan with no target_column falls back to WEKA's last-attribute default:
    # no classIndex key is sent at all.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8})
    await _run(_plan(target_column=""), fake)
    trains = [args for name, args in fake.calls if name == "weka_train"]
    assert trains and all("classIndex" not in t for t in trains)


async def test_no_model_error_carries_candidates():
    # When no model survives, the exception carries every candidate (with its error) so
    # the worker can still persist candidate_results rows for the UI.
    fake = FakeWeka({ZERO_R: 0.6, J48: 0.7, RF: 0.8}, fail_train={ZERO_R, J48, RF})
    with pytest.raises(executor.ExecutorError) as exc:
        await _run(_plan(), fake)
    assert exc.value.code == "NO_MODEL"
    assert len(exc.value.candidates) == 3
    assert all(c.failed and "training failed" in (c.error or "") for c in exc.value.candidates)
    # The message enumerates the per-candidate reasons.
    assert "train boom" in str(exc.value)


async def test_metric_missing_candidate_gets_explicit_error():
    # A model that trains and evaluates fine but whose evaluation lacks the primary metric
    # (e.g. a classification metric asked of a regression-shaped response) must be recorded
    # as a failure with a reason, not silently dropped.
    fake = FakeWeka(
        {ZERO_R: 5.0, J48: 2.0, RF: 3.0}, nominal=False
    )  # nominal=False responses carry no 'kappa'
    plan = _plan(primary_metric="kappa", secondary_metrics=[])
    with pytest.raises(executor.ExecutorError) as exc:
        await _run(plan, fake)
    assert exc.value.code == "NO_MODEL"
    assert exc.value.candidates and all(c.failed for c in exc.value.candidates)
    assert all("'kappa'" in (c.error or "") for c in exc.value.candidates)
