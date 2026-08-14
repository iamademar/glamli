"""Deterministic experiment executor (master §5.5, plan 09).

NOT an LLM agent. Given a *confirmed* experiment plan and its dataset, this drives a
fixed, reproducible WEKA pipeline through the named states the Run stage streams over
SSE, and returns a validated ``glamli_contracts.ModelReport``. It is pure
orchestration over :func:`app.services.weka_mcp.call_tool` and the approved
:mod:`app.agents.model_registry` — the LLM never chooses a class, a metric, or a
command-line option here.

The invariants the executor enforces (master §5.5):

* the primary metric is fixed from the plan *before* any result is seen — it is never
  reselected to flatter a model;
* every candidate that is trained is recorded, including failures — a model is never
  hidden because it did poorly or errored;
* only registry-approved WEKA classes run — an id outside the closed map is a hard
  error, not a silent skip;
* no dataset is deleted; preprocessing writes a *derived* namespaced dataset and the
  original ``weka_name`` is untouched;
* there is no retrain loop in here — retry/timeout policy lives in the worker.

The single WEKA entry point is injected as ``call_tool`` so unit tests can drive the
whole pipeline with a fake and no live weka-mcp. Progress is reported through
``on_progress(status, stage)`` (both the named state) so the caller can persist it and
fan it out to SSE; the executor itself does no DB or SSE work.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from glamli_contracts import (
    AttentionBin,
    CandidateResult,
    ExperimentPlan,
    FeatureAttention,
    FeatureAttentionEntry,
    ModelReport,
)

from app.agents import metrics, model_registry
from app.services import type_override
from app.services.diagnostics import class_distribution as _class_distribution
from app.services.run_timing import NullTimings, RunTimings

#: The named lifecycle states, in order (master §8 Stage 4). ``queued`` is owned by
#: the API (before the worker claims); the terminal ``completed``/``failed``/
#: ``cancelled`` are set by the worker. The executor walks the middle states.
NAMED_STATES: tuple[str, ...] = (
    "queued",
    "validating",
    "preparing_data",
    "training_baseline",
    "training_candidates",
    "evaluating",
    "running_diagnostics",
    "selecting_model",
    "generating_explanation",
    "completed",
    "failed",
    "cancelled",
)

#: Human labels for the semantic model ids (the LLM's ``candidate_model_ids``). Shown
#: in the leaderboard and the ModelReport; kept here so the executor is the single
#: place semantic id → participant-facing label is decided.
MODEL_LABELS: dict[str, str] = {
    "baseline": "Baseline (most-frequent)",
    "interpretable_tree": "Decision tree",
    "linear_model": "Linear model",
    "ensemble": "Random forest",
    "naive_bayes": "Naive Bayes",
    "bayes_net": "Bayesian network",
    "support_vector": "Support vector machine",
    "nearest_neighbor": "k-nearest neighbours",
    "rule_based": "Rule learner",
    "one_rule": "One rule",
    "decision_table": "Decision table",
    "random_tree": "Random tree",
    "fast_tree": "Fast tree",
    "boosted_trees": "Boosted trees",
    "bagged_trees": "Bagged trees",
    "neural_network": "Neural network",
    "partial_rules": "Rule list (PART)",
    "logistic_tree": "Logistic model tree",
    "decision_stump": "Decision stump",
    "kstar": "K-star neighbours",
    "locally_weighted": "Locally weighted learning",
    "simple_logistic": "Simple logistic",
    "logit_boost": "Boosted stumps (LogitBoost)",
    "random_committee": "Random committee",
    "random_subspace": "Random subspaces",
    "streaming_tree": "Streaming tree (Hoeffding)",
    "one_vs_rest": "One-vs-rest linear",
    "stochastic_gradient": "Stochastic gradient descent",
    "voted_perceptron": "Voted perceptron",
    "multinomial_bayes": "Multinomial Naive Bayes",
}

#: One-line plain-language descriptions for the semantic model ids, shown in the Setup
#: model-editor modal (the counterpart to each preprocessing step's ``description``).
#: Kept next to MODEL_LABELS so this file stays the single source of truth for how a
#: semantic model id is described to a participant.
MODEL_DESCRIPTIONS: dict[str, str] = {
    "baseline": "Always predicts the most common answer — a sanity-check floor to beat.",
    "interpretable_tree": "A flowchart of yes/no questions you can read end to end.",
    "linear_model": "Weighs each input and adds them up — simple and fast.",
    "ensemble": "Combines many trees for accuracy, at the cost of readability.",
    "naive_bayes": "Uses probability and assumes each input matters independently — fast "
    "and often surprisingly good.",
    "bayes_net": "Models how inputs probabilistically depend on each other.",
    "support_vector": "Finds the boundary that best separates classes — strong, but hard "
    "to read.",
    "nearest_neighbor": "Compares each row with similar past rows. Easy idea, but can be "
    "slower.",
    "rule_based": "Learns a short list of if-then rules you can read top to bottom.",
    "one_rule": "The simplest possible model: one rule based on a single column.",
    "decision_table": "Looks up the closest matching rows in a table of past examples.",
    "random_tree": "A single tree built from a random subset of inputs.",
    "fast_tree": "A quick, lightweight decision tree.",
    "boosted_trees": "Chains many weak trees together, each correcting the last.",
    "bagged_trees": "Averages many trees trained on random subsets of the data.",
    "neural_network": "Layers of weighted connections — flexible, but harder to explain.",
    "partial_rules": "Turns partial decision trees into a readable list of rules.",
    "logistic_tree": "A decision tree with small linear models at its leaves — accurate "
    "but slower to build.",
    "decision_stump": "A one-question tree — the simplest split possible.",
    "kstar": "Predicts from similar past rows, with a more flexible idea of 'similar'.",
    "locally_weighted": "Builds a tiny model around each row's nearest neighbours.",
    "simple_logistic": "A careful linear model that picks only the inputs it needs.",
    "logit_boost": "Chains many one-question trees, each correcting the last.",
    "random_committee": "Averages several random trees built from different random "
    "starting points.",
    "random_subspace": "Builds trees on random subsets of your columns and averages them.",
    "streaming_tree": "A tree designed to learn from data one row at a time.",
    "one_vs_rest": "Splits a multi-category problem into one linear model per category.",
    "stochastic_gradient": "Learns a linear boundary one row at a time — fast, but only "
    "for two-category targets.",
    "voted_perceptron": "A simple linear learner that votes over its past guesses — "
    "two-category targets only.",
    "multinomial_bayes": "Naive Bayes for count-style data — inputs must be "
    "non-negative numbers.",
}

class ExecutorError(RuntimeError):
    """The experiment could not be executed as planned.

    Carries a machine-readable ``code`` so the worker can persist it on the failed
    run and the Recovery agent (plan 10) can branch on it. ``candidates`` carries the
    per-candidate accumulators when the failure is a whole-pipeline one (``NO_MODEL``),
    so the worker can still persist ``candidate_results`` rows — including each model's
    error — even though no report was produced. It is empty for validating-stage
    failures that occur before any candidate exists.
    """

    def __init__(
        self,
        message: str,
        *,
        code: str = "EXECUTION_FAILED",
        candidates: list | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.candidates = candidates or []


# A single WEKA MCP tool call: (tool_name, arguments) -> decoded JSON payload.
CallTool = Callable[[str, dict], Awaitable[dict]]

# Progress reporter: (status, stage) -> awaitable. Both are the same named state.
OnProgress = Callable[[str, str], Awaitable[None]]

# Default evaluation parameters, used when a caller passes no ``evaluation_params``.
# Mirrors app.services.experiment_plan_service's DEFAULT_CV_FOLDS et al. — kept as a
# separate constant here (rather than importing that module) to avoid a service-layer
# import in the executor, which stays a pure orchestration layer over call_tool. Keep
# the two in lockstep: they must agree or a plan row with NULL columns evaluates
# differently depending on which layer resolved the fallback.
_DEFAULT_CV_FOLDS = 5
_DEFAULT_SPLIT_SEED = 42
_DEFAULT_SPLIT_TRAIN_PERCENT = 66.0
_DEFAULT_SPLIT_PRESERVE_ORDER = False


@dataclass(frozen=True)
class EvaluationParams:
    """The Setup step-5 evaluation editor's fold-count/seed/train-percent/
    preserve-order knobs, read from the persisted plan row (they are not part of the
    ``ExperimentPlan`` LLM contract). Passed to :func:`run_experiment` as
    ``evaluation_params``; ``None`` there falls back to the module defaults below."""

    cv_folds: int = _DEFAULT_CV_FOLDS
    split_seed: int = _DEFAULT_SPLIT_SEED
    split_train_percent: float = _DEFAULT_SPLIT_TRAIN_PERCENT
    split_preserve_order: bool = _DEFAULT_SPLIT_PRESERVE_ORDER


def _label(model_id: str) -> str:
    return MODEL_LABELS.get(model_id, model_id)


def _metric_value(evaluation: dict, metric: str) -> float | None:
    """Pull the plan's primary/secondary metric out of a WEKA evaluate response."""
    field = metrics.weka_field(metric)
    if field is None:
        return None
    value = evaluation.get(field)
    return float(value) if isinstance(value, int | float) else None


def _is_better(metric: str, candidate: float, incumbent: float) -> bool:
    if metric in metrics.LOWER_IS_BETTER:
        return candidate < incumbent
    return candidate > incumbent


class _Candidate:
    """Executor-internal accumulator for one model as it moves through the pipeline."""

    def __init__(self, model_id: str, weka_class: str, *, is_baseline: bool):
        self.model_id = model_id
        self.label = _label(model_id)
        self.weka_class = weka_class
        self.is_baseline = is_baseline
        self.weka_model_name: str | None = None
        self.evaluation: dict | None = None
        self.primary_value: float | None = None
        self.secondary: dict[str, float] = {}
        # Regression only; populated per-candidate (Model Card feature) via
        # weka_diag_residuals, never for the baseline (see running_diagnostics below).
        self.residual_summary: dict | None = None
        # Per-fold cross-validation spread (review item 2 — CV variation): the
        # ``foldStats`` block weka_evaluate returns when perFold=True. Populated per
        # candidate for cross-validation runs; None for percentage-split or on failure.
        self.cv_variation: dict | None = None
        # Regression only: the sampled actual/predicted/error point cloud (review item
        # 3 — error plot) from weka_diag_residuals. Kept alongside residual_summary so
        # the modal can draw an actual-vs-predicted scatter, not just the summary.
        self.residual_points: list[dict] | None = None
        self.failed = False
        self.error: str | None = None
        # Set during selection/ranking; read by the caller when persisting rows.
        self.is_selected_flag = False
        self.rank: int | None = None


async def run_experiment(
    plan: ExperimentPlan,
    *,
    weka_dataset: str,
    run_id: str,
    call_tool: CallTool,
    on_progress: OnProgress,
    is_cancelled: Callable[[], Awaitable[bool]] | None = None,
    override_filters: list[dict] | None = None,
    dataset_attributes: list[dict] | None = None,
    evaluation_params: EvaluationParams | None = None,
    timings: RunTimings | None = None,
) -> tuple[ModelReport, list[_Candidate]]:
    """Run the confirmed ``plan`` against ``weka_dataset`` and return the report.

    ``weka_dataset`` is the dataset's server-controlled ``weka_name``. ``run_id`` names
    the derived prepared dataset uniquely. ``call_tool`` is the injected WEKA entry
    point; ``on_progress`` is awaited at each named state. ``is_cancelled`` (optional)
    is polled between stages so a cancelled run stops promptly.

    ``override_filters`` are per-column type-cast filter specs derived from the user's
    domain-spec type overrides (see :mod:`app.services.type_override`). They are
    prepended to the preprocessing chain so a cast (e.g. numeric → nominal) runs before
    steps like one-hot encoding, and — like preprocessing — they are baked into the
    FilteredClassifier so predict-time parity holds.

    ``dataset_attributes`` is the dataset's ``attributes`` JSON (``[{name, type, ...}]``
    in WEKA attribute order). It is used both to resolve ``plan.target_column`` to a
    0-based ``classIndex`` passed to ``weka_train`` (so the model is trained against the
    column the user actually chose — without it, or with an empty ``target_column``, WEKA
    falls back to its last-attribute default) and to resolve ``plan.excluded_columns`` to a
    ``Remove`` filter prepended to the training chain, so the user's excluded columns are
    dropped inside cross-validation and baked out of the saved model.

    ``evaluation_params`` are the Setup step-5 editor's fold-count/seed/train-percent/
    preserve-order knobs. They are NOT part of the ``ExperimentPlan`` contract (the LLM
    never proposes them — see ``experiment_plan_service.save_plan``), so the caller
    passes them separately, read from the persisted plan row. ``None`` (the default)
    falls back to the historical hardcoded values, so existing test callers that don't
    pass this keep behaving exactly as before.

    ``timings`` (optional) accumulates per-phase wall-clock so the worker can log where
    a run's time actually went. Purely diagnostic — it never changes what runs. ``None``
    installs a no-op, so callers that don't care (and every existing test) are unaffected.

    Returns ``(report, candidates)`` — the validated contract plus the per-candidate
    accumulators so the caller can persist ``candidate_results`` rows (including
    failures). Raises :class:`ExecutorError` for a validating-stage rejection or a
    pipeline that cannot yield any evaluated model.
    """

    timer = timings if timings is not None else NullTimings()

    async def _check_cancel() -> None:
        if is_cancelled is not None and await is_cancelled():
            raise ExecutorError("run cancelled", code="CANCELLED")

    # 1. validating — the plan was validated at save time, but re-resolve every id now
    #    so a registry change or a stale plan can't smuggle an unapproved class through.
    await on_progress("validating", "validating")
    task_type = plan.task_type
    if not plan.candidate_model_ids:
        raise ExecutorError("plan lists no candidate models", code="EMPTY_PLAN")
    try:
        resolved = model_registry.resolve_all(task_type, plan.candidate_model_ids)
    except model_registry.UnknownModelId as exc:
        raise ExecutorError(str(exc), code="UNAPPROVED_MODEL") from exc
    # The baseline must always run so the result is interpretable (master §5.4); add it
    # if the plan omitted it.
    if "baseline" not in resolved:
        resolved = {"baseline": model_registry.resolve(task_type, "baseline"), **resolved}

    # Resolve the plan's target column to a 0-based WEKA class index NOW, in validating,
    # so the whole pipeline trains against the column the user chose (master §5.5) rather
    # than WEKA's silent last-attribute default. A target that isn't in the dataset's
    # attributes is a hard, non-recoverable error (retrying reproduces it) — correctness
    # over training the wrong column. An empty target_column (a legacy row) → no index →
    # WEKA's last-attribute fallback, preserving pre-fix behaviour.
    class_index: int | None = None
    if plan.target_column:
        one_based = type_override.attr_index(dataset_attributes or [], plan.target_column)
        if one_based is None:
            raise ExecutorError(
                f"target column '{plan.target_column}' is not in the dataset's attributes",
                code="TARGET_NOT_FOUND",
            )
        class_index = one_based - 1

    # 2. preparing_data — resolve the approved preprocessing to WEKA filter specs and
    #    bake them into each model at train time (a FilteredClassifier), rather than
    #    pre-transforming a derived dataset. This guarantees train/predict parity: the
    #    saved model applies the same filters to a raw instance at predict time, so
    #    POST /api/predictions can pass the participant's raw inputs with no risk of a
    #    schema mismatch. The original weka_name is never mutated; training and
    #    evaluation both run on it (the FilteredClassifier filters inside CV too, so the
    #    metrics stay honest and comparable to the baseline). No steps → no filters.
    await _check_cancel()
    await on_progress("preparing_data", "preparing_data")
    training_dataset = weka_dataset
    # Filter order matters and is fixed here: first drop the user's excluded columns, then
    # apply per-column type casts, then the approved preprocessing steps. Removal comes
    # first so a cast/one-hot never runs against a column that's about to be dropped; a
    # cast like numeric → nominal must in turn precede one-hot encoding to have any effect.
    # Baked into the FilteredClassifier, this removes the columns inside cross-validation
    # and out of the saved model, so predict-time parity holds (a raw instance may still
    # carry the excluded columns — WEKA ignores them). classIndex is resolved above against
    # the original attribute order and Remove preserves the class attribute, so the target
    # (never in the remove range) stays correct.
    remove_filters = type_override.remove_filter(
        dataset_attributes or [], plan.excluded_columns, target_column=plan.target_column
    )
    training_filters = [
        *remove_filters,
        *(override_filters or []),
        *_preprocessing_filters(plan.preprocessing_steps),
    ]
    # A plan that asked for preprocessing but whose steps all map to nothing approved
    # is surfaced as a report warning rather than silently applying no preprocessing.
    preprocessing_dropped = bool(plan.preprocessing_steps) and not _preprocessing_filters(
        plan.preprocessing_steps
    )

    # Order candidates baseline-first (deterministic), preserving plan order otherwise.
    ordered_ids = ["baseline"] + [m for m in plan.candidate_model_ids if m != "baseline"]
    candidates = [
        _Candidate(mid, resolved[mid], is_baseline=(mid == "baseline"))
        for mid in ordered_ids
        if mid in resolved
    ]

    # 3 & 4. training_baseline then training_candidates. A per-model failure is recorded
    #        on that candidate and the pipeline continues (master §5.5).
    for candidate in candidates:
        await _check_cancel()
        state = "training_baseline" if candidate.is_baseline else "training_candidates"
        await on_progress(state, state)
        candidate.weka_model_name = f"{training_dataset}_{candidate.model_id}_{run_id}"
        train_args: dict = {
            "dataset": training_dataset,
            "algorithm": candidate.weka_class,
            "modelName": candidate.weka_model_name,
        }
        # Train against the user's chosen target (0-based). Omit the key for a legacy
        # empty target so WEKA keeps its last-attribute default.
        if class_index is not None:
            train_args["classIndex"] = class_index
        # Performance-only options (thread count). RandomForest defaults to a SINGLE
        # execution slot, and weka_evaluate's cross-validation re-trains a fresh copy of the
        # classifier per fold — so a 10-fold CV of a 100-tree forest is ~1000 sequential tree
        # builds inside one blocking HTTP request, which overran the fixed ~240s Container
        # Apps ingress timeout and surfaced to participants as a bare HTTP 504. These flags
        # change execution strategy only, never the hypothesis space or the predictions (see
        # model_registry.performance_options), and WEKA serialises them into the saved model,
        # so AbstractClassifier.makeCopy carries them into evaluation. Omit the key entirely
        # for classes that take none, matching the classIndex/filters idiom.
        perf_options = model_registry.performance_options(candidate.weka_class)
        if perf_options:
            train_args["options"] = perf_options
        # Bake the approved preprocessing into the model (FilteredClassifier) so it is
        # reproduced at predict time; omit the key entirely when there is nothing to apply.
        if training_filters:
            train_args["filters"] = training_filters
        try:
            with timer.phase(f"train:{candidate.model_id}"):
                await call_tool("weka_train", train_args)
        except Exception as exc:
            candidate.failed = True
            candidate.error = f"training failed: {exc}"

    # 5. evaluating — evaluate every successfully trained model with the plan's fixed
    #    method + metric.
    await _check_cancel()
    await on_progress("evaluating", "evaluating")
    eval_args = _evaluation_args(plan, evaluation_params or EvaluationParams())
    for candidate in candidates:
        if candidate.failed:
            continue
        try:
            with timer.phase(f"evaluate:{candidate.model_id}"):
                evaluation = await call_tool(
                    "weka_evaluate",
                    {
                        "model": candidate.weka_model_name,
                        "dataset": training_dataset,
                        **eval_args,
                    },
                )
        except Exception as exc:
            candidate.failed = True
            candidate.error = f"evaluation failed: {exc}"
            continue
        candidate.evaluation = evaluation
        # Per-fold CV spread, when the response carries it (cross-validation + perFold).
        # Best-effort: a missing/misshaped block just leaves cv_variation None.
        fold_stats = evaluation.get("foldStats")
        candidate.cv_variation = fold_stats if isinstance(fold_stats, dict) else None
        candidate.primary_value = _metric_value(evaluation, plan.primary_metric)
        # An evaluation that succeeded but produced no value for the primary metric means
        # the model was evaluated down the wrong branch (e.g. a regression metric asked of
        # a model WEKA trained against a nominal class). Record it as a failure with a
        # reason rather than dropping it silently, so the run's failure is explainable.
        if candidate.primary_value is None:
            candidate.failed = True
            candidate.error = (
                f"evaluation returned no value for the primary metric "
                f"'{plan.primary_metric}' — the model was likely trained against a target "
                "incompatible with this task type"
            )
            continue
        for metric in plan.secondary_metrics:
            value = _metric_value(evaluation, metric)
            if value is not None:
                candidate.secondary[metric] = value

    evaluated = [c for c in candidates if not c.failed and c.primary_value is not None]
    if not evaluated:
        details = "; ".join(f"{c.label}: {c.error}" for c in candidates if c.error)
        raise ExecutorError(
            "no candidate model could be trained and evaluated"
            + (f" ({details})" if details else ""),
            code="NO_MODEL",
            candidates=candidates,
        )

    # 6. running_diagnostics — task-appropriate, on the selected candidate only (chosen
    #    next). We first pick the winner so diagnostics run on the model we report.
    await _check_cancel()
    await on_progress("selecting_model", "selecting_model")
    selected = _select(evaluated, plan.primary_metric)
    _rank(evaluated, plan.primary_metric)
    selected.is_selected_flag = True  # marker read by the caller when persisting

    await _check_cancel()
    await on_progress("running_diagnostics", "running_diagnostics")

    # Once-per-run, dataset-/winner-level diagnostics for the review checklist. All are
    # best-effort (never fail the run) and default to None so an old row or a WEKA
    # hiccup degrades gracefully in the modal.
    #   - feature_ranking (item 5 — what did it learn / leakage): a model-agnostic
    #     InfoGain ranking over the training columns.
    #   - feature_attention (item 5 — the §05 redesign): per top-ranked column, the value
    #     ranges and, per range, the focus-class rate (classification) or target mean
    #     (regression) — the interactive "what did it pay attention to" evidence.
    #   - winner_diagnostics (item 6 — threshold/probability quality): the classification
    #     curves that were previously computed and thrown away.
    #
    # The overfitting signal (item 5) is NOT computed here any more. It used to be a
    # learning curve — 4 fractions x 10-fold CV = 40 extra model builds on the winner, the
    # most expensive model in the run, measured at ~200s of a ~460s run — and only ever its
    # first and last points were read. The same question is now answered by the train-vs-CV
    # gap that rides along free on the per-fold evaluation (``cv_variation.gap``), so the
    # curve call is gone. ``learning_curve`` stays on the report contract as None: rows
    # written before this change still carry a real curve and must keep rendering.
    with timer.phase("diag:feature_ranking"):
        feature_ranking = await _run_feature_ranking(training_dataset, call_tool)
    learning_curve = None
    selected_class_distribution = (
        _class_distribution(selected.evaluation) if selected.evaluation else None
    )
    with timer.phase("diag:feature_attention"):
        feature_attention = await _run_feature_attention(
            training_dataset,
            task_type,
            feature_ranking,
            selected_class_distribution,
            plan.target_column,
            call_tool,
        )
    winner_diagnostics: dict = {}

    if task_type == "regression":
        # Model Card feature: a per-candidate residual summary for every evaluated,
        # non-baseline candidate (not just the winner) so every leaderboard row can
        # answer "where is it wrong". This is the only new per-candidate WEKA
        # round-trip the executor adds; run it concurrently rather than serially so
        # the added latency is roughly one round-trip's worth of wall-clock time, not
        # N. The baseline (ZeroR) is skipped — a constant predictor's residual
        # pattern is not diagnostic information worth an extra call.
        targets = [c for c in evaluated if not c.is_baseline]
        with timer.phase("diag:residuals"):
            results = await asyncio.gather(
                *[_run_residuals_for_candidate(c, training_dataset, call_tool) for c in targets]
            )
        for candidate, residuals in zip(targets, results, strict=True):
            candidate.residual_summary = residuals
            # The residuals response already carries the sampled point cloud; surface it
            # separately (review item 3 — error plot) without a second WEKA round-trip.
            points = (residuals or {}).get("points")
            candidate.residual_points = points if isinstance(points, list) else None
    else:
        # classification: capture the curve diagnostics on the winner (review item 6 —
        # threshold/probability quality) instead of discarding them. Best-effort: a
        # failed curve just leaves that key absent. The numbers the report needs
        # (confusion matrix, per-class) are already on every candidate's evaluation.
        for key, tool in (
            ("thresholdCurve", "weka_diag_threshold_curve"),
            ("prCurve", "weka_diag_pr_curve"),
            ("calibration", "weka_diag_calibration"),
        ):
            try:
                with timer.phase(f"diag:{key}"):
                    result = await call_tool(
                        tool, {"model": selected.weka_model_name, "dataset": training_dataset}
                    )
                if isinstance(result, dict):
                    winner_diagnostics[key] = result
            except Exception:
                continue
    residual_summary = selected.residual_summary

    # Build the validated report.
    baseline = next((c for c in candidates if c.is_baseline and not c.failed), None)
    warnings: list[str] = []
    if preprocessing_dropped:
        warnings.append("Requested preprocessing could not be applied; used raw data.")
    for candidate in candidates:
        if candidate.failed:
            warnings.append(f"{candidate.label} was not usable: {candidate.error}")

    report = ModelReport(
        selected_model_id=selected.model_id,
        selected_model_label=selected.label,
        primary_metric_name=plan.primary_metric,
        primary_metric_value=float(selected.primary_value or 0.0),
        baseline_metric_value=float(
            (baseline.primary_value if baseline and baseline.primary_value is not None else 0.0)
        ),
        candidate_results=[
            CandidateResult(
                model_id=c.model_id,
                model_label=c.label,
                primary_metric_value=float(c.primary_value or 0.0),
                secondary_metrics=c.secondary,
                cv_variation=c.cv_variation,
                residual_points=c.residual_points,
            )
            for c in evaluated
        ],
        confusion_matrix=(
            selected.evaluation.get("confusionMatrix") if selected.evaluation else None
        ),
        class_distribution=selected_class_distribution,
        residual_summary=residual_summary,
        feature_ranking=feature_ranking,
        learning_curve=learning_curve,
        feature_attention=feature_attention,
        diagnostics=winner_diagnostics or None,
        limitations=list(plan.limitations),
        warnings=warnings,
    )
    return report, candidates


def _select(evaluated: list[_Candidate], metric: str) -> _Candidate:
    """Deterministically pick the best candidate by the fixed primary metric.

    Tie-break is stable: the first candidate in pipeline order (baseline-first, then
    plan order) wins a tie, so the same plan always selects the same model.
    """
    best = evaluated[0]
    for candidate in evaluated[1:]:
        assert candidate.primary_value is not None and best.primary_value is not None
        if _is_better(metric, candidate.primary_value, best.primary_value):
            best = candidate
    return best


def _rank(evaluated: list[_Candidate], metric: str) -> None:
    """Assign 1-based ``rank`` on each candidate by the primary metric (best = 1)."""
    ordered = sorted(
        evaluated,
        key=lambda c: (c.primary_value or 0.0),
        reverse=metric not in metrics.LOWER_IS_BETTER,
    )
    for i, candidate in enumerate(ordered, start=1):
        candidate.rank = i


def _evaluation_args(plan: ExperimentPlan, params: EvaluationParams) -> dict:
    """Translate the plan's evaluation method + ``params`` into weka_evaluate arguments."""
    if plan.evaluation_method == "cross_validation":
        return {
            "method": "cross_validation",
            "folds": params.cv_folds,
            "seed": params.split_seed,
            # Ask for the per-fold spread (review item 2 — CV variation) alongside the
            # aggregate. Additive server-side: the aggregate metrics the run is selected
            # on are unchanged; this only adds a "foldStats" block to the response.
            "perFold": True,
        }
    return {
        "method": "percentage_split",
        "trainPercent": params.split_train_percent,
        "seed": params.split_seed,
        "preserveOrder": params.split_preserve_order,
    }


#: The closed set of preprocessing steps the executor knows how to apply, each mapped
#: to its WEKA filter spec, a short human label, a one-line description, and a static
#: "why" fallback sentence — all shown to the planner LLM and the Setup edit modal. This
#: is the single source of truth: :func:`_preprocessing_filters` resolves against it, the
#: planner prompt enumerates its ids (via :func:`approved_preprocessing`), and the Setup
#: modal's option list is built from it (via :func:`preprocessing_catalog`) so the user
#: only ever sees a step that will actually run. Adding a step here makes it available
#: end-to-end; an id outside this map is dropped with a report warning (master §5.5).
#:
#: The ``why`` sentences are the *fallback* rationale shown when the planner did not emit
#: a dataset-specific reason (older plans, or a step it left unexplained). They are
#: mirrored on the frontend in ``planLabels.ts`` (``PREP_WHY``) — keep the two in sync.
PREPROCESSING_STEPS: dict[str, dict[str, str]] = {
    "impute_missing": {
        "filter": "weka.filters.unsupervised.attribute.ReplaceMissingValues",
        "label": "Fill in missing values",
        "description": "Fill missing values with the attribute mean/mode.",
        "why": "Some rows have blanks, so we fill them in before training.",
    },
    "normalize": {
        "filter": "weka.filters.unsupervised.attribute.Normalize",
        "label": "Normalize numbers (0–1)",
        "description": "Scale numeric attributes to a fixed [0, 1] range.",
        "why": "Your numeric columns are on very different scales, so we rescale them to a common range.",
    },
    "standardize": {
        "filter": "weka.filters.unsupervised.attribute.Standardize",
        "label": "Standardize numbers",
        "description": "Rescale numeric attributes to zero mean and unit variance.",
        "why": "Your numeric columns have different spreads, so we rescale them to a common footing.",
    },
    "one_hot_encode": {
        "filter": "weka.filters.unsupervised.attribute.NominalToBinary",
        "label": "One-hot encode categories",
        "description": "Expand nominal attributes into binary indicator columns.",
        "why": "Some columns are text categories, which models can't read directly.",
    },
    "discretize_numeric": {
        "filter": "weka.filters.unsupervised.attribute.NumericToNominal",
        "label": "Turn numbers into categories",
        "description": "Convert numeric attributes to nominal (each distinct value a category).",
        "why": "Some numeric columns work better grouped into bands.",
    },
}


def approved_preprocessing() -> list[str]:
    """The approved preprocessing step ids, for the planner prompt's closed set."""
    return list(PREPROCESSING_STEPS.keys())


def preprocessing_catalog(available_classnames: set[str] | None = None) -> list[dict]:
    """The runnable preprocessing steps as ``{id, label, description, available}`` dicts.

    Drives the Setup edit modal's option list. Every entry is a step the executor can
    actually apply (``PREPROCESSING_STEPS`` is the single source of truth), so a saved
    plan built from these ids always runs. ``available`` reflects whether WEKA currently
    reports the step's underlying filter class present: pass the set of classnames from
    ``weka_list_filters`` to gate on live capability, or ``None`` to mark every step
    available (graceful fallback when the live read is unavailable).
    """
    return [
        {
            "id": step_id,
            "label": spec["label"],
            "description": spec["description"],
            "available": (
                True if available_classnames is None else spec["filter"] in available_classnames
            ),
        }
        for step_id, spec in PREPROCESSING_STEPS.items()
    ]


def model_catalog(task_type: str, ineligible: dict[str, str] | None = None) -> list[dict]:
    """The candidate models a user may choose from in the Setup model editor.

    One entry per approved semantic id for ``task_type`` (:mod:`app.agents.model_registry`
    is the single source of truth for *which* ids apply to a task), each carrying its
    participant-facing ``label`` (MODEL_LABELS) and one-line ``description``
    (MODEL_DESCRIPTIONS). The counterpart to :func:`preprocessing_catalog`.

    ``ineligible`` maps semantic id → participant-facing reason for the ids the current
    dataset cannot run (``experiment_plan_service.model_ineligibility`` computes it from
    the registry's MODEL_CONSTRAINTS). Those options come back ``available=False`` with
    an ``unavailable_reason`` so the editor can grey them out. With no ``ineligible``
    map (older callers, or no dataset context) every option is available — the registry
    itself is a closed, startup-validated set. ``is_baseline`` flags the one model the
    plan must always include (the executor prepends it regardless) so the editor can
    lock its checkbox.
    """
    ineligible = ineligible or {}
    return [
        {
            "id": model_id,
            "label": MODEL_LABELS.get(model_id, model_id),
            "description": MODEL_DESCRIPTIONS.get(model_id, ""),
            "available": model_id not in ineligible,
            "unavailable_reason": ineligible.get(model_id),
            "is_baseline": model_id == "baseline",
            "family": model_registry.family(model_id),
        }
        for model_id in model_registry.approved_ids(task_type)  # type: ignore[arg-type]
    ]


def _preprocessing_filters(steps: list[str]) -> list[dict]:
    """Map approved preprocessing step ids to WEKA filter specs.

    Only the small, approved set is honoured; an unrecognised step is dropped (the
    report warns) rather than passed through as an arbitrary filter (master §5.5).
    """
    return [{"filter": PREPROCESSING_STEPS[s]["filter"]} for s in steps if s in PREPROCESSING_STEPS]


async def _run_residuals_for_candidate(
    candidate: _Candidate, dataset: str, call_tool: CallTool
) -> dict | None:
    """Best-effort residual summary for ONE regression candidate.

    Never raises: a diagnostic failure leaves that candidate's residual_summary
    None and never fails the run (mirrors the executor's existing diagnostics
    best-effort policy).
    """
    try:
        residuals = await call_tool(
            "weka_diag_residuals",
            {"model": candidate.weka_model_name, "dataset": dataset},
        )
        return residuals if isinstance(residuals, dict) else None
    except Exception:
        return None


async def _run_feature_ranking(dataset: str, call_tool: CallTool) -> list[dict] | None:
    """Best-effort model-agnostic feature ranking for the run (review item 5).

    InfoGain + Ranker over the training columns, so the modal can show what the model
    could have learned from and flag a suspiciously dominant column (possible leakage).
    Dataset-level, so it is computed once per run, not per candidate. Never raises: a
    failure returns None and the run is unaffected.
    """
    try:
        result = await call_tool(
            "weka_attribute_selection",
            {
                "dataset": dataset,
                "evaluator": "weka.attributeSelection.InfoGainAttributeEval",
                "search": "weka.attributeSelection.Ranker",
            },
        )
        ranking = (result or {}).get("ranking") if isinstance(result, dict) else None
        return ranking if isinstance(ranking, list) else None
    except Exception:
        return None


#: How many top-ranked columns get the interactive per-bin breakdown. Bounds the extra
#: WEKA round-trips (one histogram / target-stats call per feature) under the Container
#: Apps request ceiling; the rest keep only their ranking bar.
_ATTENTION_TOP_N = 6
#: Equal-width bins per numeric feature (nominal features bin by value). Three keeps the
#: ranges readable ("Under 2 min / 2–4 min / Over 4 min") the way the mockups draw them.
_ATTENTION_BINS = 3


async def _run_feature_attention(
    dataset: str,
    task_type: str,
    feature_ranking: list[dict] | None,
    class_distribution: dict | None,
    target_column: str | None,
    call_tool: CallTool,
) -> FeatureAttention | None:
    """Best-effort "what the model paid attention to" evidence (review item 5 — the §05
    redesign). For the top :data:`_ATTENTION_TOP_N` ranked columns, derive each column's
    value ranges (bins) and, per range, the focus-class rate (classification) or the
    target mean/IQR (regression).

    Depends on ``feature_ranking`` for the column names + importance bar, so it returns
    None when no ranking was captured (there is nothing to expand). Never raises: any
    WEKA hiccup on a single feature drops that feature; a total failure returns None and
    the run is unaffected (the frontend falls back to the plain ranking bars).
    """
    if not isinstance(feature_ranking, list) or not feature_ranking:
        return None
    try:
        ranked = [
            r
            for r in feature_ranking
            if isinstance(r, dict)
            and isinstance(r.get("attribute"), str)
            and r["attribute"] != target_column
        ][:_ATTENTION_TOP_N]
        if not ranked:
            return None

        if task_type == "regression":
            return await _attention_regression(dataset, ranked, call_tool)
        return await _attention_classification(dataset, ranked, class_distribution, call_tool)
    except Exception:
        return None


async def _attention_classification(
    dataset: str,
    ranked: list[dict],
    class_distribution: dict | None,
    call_tool: CallTool,
) -> FeatureAttention | None:
    """Per-feature class-rate bins via ``weka_histogram`` grouped by class.

    Calls are made SEQUENTIALLY, not via ``asyncio.gather``: the worker's ``call_tool``
    records every WEKA call as a ``tool_calls`` row on a single shared DB session, and
    concurrent commits on that session corrupt it ("Session.add() during flush"). One
    call per feature, each best-effort — a single failure drops just that feature.
    """
    class_labels: list[str] | None = None
    features: list[FeatureAttentionEntry] = []
    for entry in ranked:
        try:
            result = await call_tool(
                "weka_histogram",
                {
                    "dataset": dataset,
                    "attribute": entry["attribute"],
                    "bins": _ATTENTION_BINS,
                    "groupBy": "class",
                },
            )
        except Exception:
            continue
        if not isinstance(result, dict):
            continue
        if class_labels is None:
            labels = result.get("classLabels")
            if isinstance(labels, list):
                class_labels = [str(x) for x in labels]
        bins = _attention_class_bins(result.get("bins"))
        if not bins:
            continue
        features.append(
            FeatureAttentionEntry(
                attribute=str(entry["attribute"]),
                index=int(entry.get("index", 0)),
                merit=_as_float(entry.get("merit")),
                bins=bins,
            )
        )

    if not features:
        return None

    # Overall base rate per class, and the focus class = rarest (matches the minority
    # class the rest of the Run page highlights in q3/q4).
    base_rates: dict[str, float] | None = None
    focus_class: str | None = None
    if isinstance(class_distribution, dict) and class_distribution:
        total = sum(v for v in class_distribution.values() if isinstance(v, int | float))
        if total > 0:
            base_rates = {
                str(k): round(v / total, 4)
                for k, v in class_distribution.items()
                if isinstance(v, int | float)
            }
            focus_class = min(class_distribution, key=lambda k: class_distribution[k])
            focus_class = str(focus_class)

    return FeatureAttention(
        task_type="classification",
        class_labels=class_labels,
        focus_class=focus_class,
        base_rates=base_rates,
        features=features,
    )


def _attention_class_bins(raw: object) -> list[AttentionBin]:
    """Convert a histogram's ``bins`` (each ``{count, byClass}``) into AttentionBins with
    per-class rates. Numeric bins carry ``lo``/``hi``; nominal carry ``value``."""
    if not isinstance(raw, list):
        return []
    bins: list[AttentionBin] = []
    for b in raw:
        if not isinstance(b, dict):
            continue
        count = int(b.get("count", 0) or 0)
        by_class = b.get("byClass")
        rates: dict[str, float] | None = None
        if isinstance(by_class, dict) and count > 0:
            rates = {
                str(k): round(v / count, 4)
                for k, v in by_class.items()
                if isinstance(v, int | float)
            }
        value = b.get("value")
        if value is not None:
            bins.append(
                AttentionBin(
                    label=str(value),
                    kind="nominal",
                    value=str(value),
                    count=count,
                    rates=rates,
                )
            )
        else:
            lo = _as_float(b.get("lo"))
            hi = _as_float(b.get("hi"))
            bins.append(
                AttentionBin(
                    label=_numeric_bin_label(lo, hi),
                    kind="numeric",
                    lo=lo,
                    hi=hi,
                    count=count,
                    rates=rates,
                )
            )
    return bins


async def _attention_regression(
    dataset: str,
    ranked: list[dict],
    call_tool: CallTool,
) -> FeatureAttention | None:
    """Per-feature target-mean bins via ``weka_attribute_target_stats``.

    Sequential, not ``asyncio.gather`` — same shared-session telemetry constraint as
    :func:`_attention_classification` (concurrent ``call_tool`` commits corrupt the
    worker's one DB session). One call per feature, each best-effort.
    """
    target_mean: float | None = None
    features: list[FeatureAttentionEntry] = []
    for entry in ranked:
        try:
            result = await call_tool(
                "weka_attribute_target_stats",
                {"dataset": dataset, "attribute": entry["attribute"], "bins": _ATTENTION_BINS},
            )
        except Exception:
            continue
        if not isinstance(result, dict):
            continue
        if target_mean is None:
            target_mean = _as_float(result.get("targetMean"))
        bins = _attention_target_bins(result.get("bins"))
        if not bins:
            continue
        features.append(
            FeatureAttentionEntry(
                attribute=str(entry["attribute"]),
                index=int(entry.get("index", 0)),
                spread_share=_as_float(result.get("spreadShare")),
                bins=bins,
            )
        )

    if not features:
        return None
    return FeatureAttention(
        task_type="regression",
        target_mean=target_mean,
        features=features,
    )


def _attention_target_bins(raw: object) -> list[AttentionBin]:
    """Convert attribute-target-stats ``bins`` (each ``{count, targetMean, q1, q3}``) into
    AttentionBins carrying the target mean + IQR."""
    if not isinstance(raw, list):
        return []
    bins: list[AttentionBin] = []
    for b in raw:
        if not isinstance(b, dict):
            continue
        count = int(b.get("count", 0) or 0)
        q1 = _as_float(b.get("q1"))
        q3 = _as_float(b.get("q3"))
        iqr = [q1, q3] if q1 is not None and q3 is not None else None
        value = b.get("value")
        if value is not None:
            bins.append(
                AttentionBin(
                    label=str(value),
                    kind="nominal",
                    value=str(value),
                    count=count,
                    target_mean=_as_float(b.get("targetMean")),
                    target_iqr=iqr,
                )
            )
        else:
            lo = _as_float(b.get("lo"))
            hi = _as_float(b.get("hi"))
            bins.append(
                AttentionBin(
                    label=_numeric_bin_label(lo, hi),
                    kind="numeric",
                    lo=lo,
                    hi=hi,
                    count=count,
                    target_mean=_as_float(b.get("targetMean")),
                    target_iqr=iqr,
                )
            )
    return bins


def _numeric_bin_label(lo: float | None, hi: float | None) -> str:
    """A compact range label from a numeric bin's edges (the frontend rewrites these into
    unit-aware phrasing; this is a readable fallback and the modal's default caption)."""
    if lo is None and hi is None:
        return "range"
    lo_s = _trim_number(lo) if lo is not None else "…"
    hi_s = _trim_number(hi) if hi is not None else "…"
    return f"{lo_s}–{hi_s}"


def _trim_number(v: float) -> str:
    """Format a bin edge without a trailing ``.0`` for whole numbers."""
    return str(int(v)) if float(v).is_integer() else str(round(v, 2))


def _as_float(v: object) -> float | None:
    """Coerce a WEKA numeric field to float, or None if absent/non-numeric."""
    if isinstance(v, bool):
        return None
    if isinstance(v, int | float):
        return float(v)
    return None
