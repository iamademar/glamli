"""Approved evaluation-metric registry: anchored to what WEKA actually computes.

Sibling of :mod:`app.agents.model_registry`. The Experiment Planner LLM only ever
emits a *semantic* metric id from the closed set below, and every layer that touches a
metric — the frozen prompt, the ``ExperimentPlan`` schema, plan validation, and the
deterministic executor — reads THIS table. That keeps the whole pipeline consistent:
no metric can be "valid" in a plan that WEKA cannot produce, and the number a model is
selected on is exactly the number WEKA reported.

The canonical set is derived from the WEKA Java API's evaluate output
(``services/weka-api`` ``EvaluationService.summarize``), which returns, at the top
level:

* classification (nominal class): ``accuracy``, ``kappa``, ``weightedFMeasure``;
* regression (numeric class): ``rmse``, ``mae``, ``correlationCoefficient``.

So the approved ids map one-to-one onto a real top-level WEKA field. Metrics WEKA only
exposes *per class* (precision/recall/per-class F1) or not at all as a single number
(a global AUC) are deliberately excluded — a plan may not choose them.

``f1`` maps to ``weightedFMeasure`` (the weighted-average F1 across classes) — this is
what the executor already used, so nothing about the computed number changes.

:func:`normalize_metric` is the reliability net: the LLM tends to write friendly names
(``"F1-score"``, ``"R²"``), so we fold common aliases + casing onto the canonical id
before validation. Anything that cannot map to a WEKA-backed metric for the task
returns ``None`` and is rejected with a clear message.
"""

from __future__ import annotations

from typing import Literal

TaskType = Literal["classification", "regression"]

#: Canonical metric id -> the WEKA evaluate field it reads. Split by task because the
#: available fields differ (classification vs regression class).
CLASSIFICATION_METRICS: dict[str, str] = {
    "accuracy": "accuracy",
    "f1": "weightedFMeasure",
    "kappa": "kappa",
}
REGRESSION_METRICS: dict[str, str] = {
    "rmse": "rmse",
    "mae": "mae",
    "correlation": "correlationCoefficient",
}

#: id -> WEKA field, for BOTH tasks (the executor reads a run's single task, but the
#: field name is unambiguous across tasks).
WEKA_FIELD: dict[str, str] = {**CLASSIFICATION_METRICS, **REGRESSION_METRICS}

METRICS_BY_TASK: dict[str, dict[str, str]] = {
    "classification": CLASSIFICATION_METRICS,
    "regression": REGRESSION_METRICS,
}

#: Metrics where a smaller value is the better model (regression error metrics).
LOWER_IS_BETTER: frozenset[str] = frozenset({"rmse", "mae"})

#: Human display name per canonical id — the single backend source for metric labels,
#: mirrored on the frontend (``planLabels.METRIC_LABELS``). Covers every id in both task
#: tables; a parity test asserts it matches :data:`ALL_METRIC_IDS`.
METRIC_LABELS: dict[str, str] = {
    "accuracy": "Accuracy",
    "f1": "Weighted F1",
    "kappa": "Cohen's kappa",
    "rmse": "RMSE",
    "mae": "MAE",
    "correlation": "Correlation coefficient",
}

#: One plain sentence per metric, for the Setup metric editor's per-option explanation
#: (surfaced through ``MetricOption.description``). Same id coverage as METRIC_LABELS.
METRIC_DESCRIPTIONS: dict[str, str] = {
    "accuracy": "The share of rows the model labels correctly. Simple, but can look "
    "strong when one class dominates.",
    "f1": "Balances catching each class against false alarms, averaged across classes "
    "by their size — fairer than accuracy when the classes are imbalanced.",
    "kappa": "Accuracy corrected for what you'd get by guessing — 0 means no better "
    "than chance, 1 means perfect.",
    "rmse": "Typical size of the prediction error, penalising big misses more heavily. "
    "Lower is better.",
    "mae": "Average size of the prediction error, treating every miss equally. "
    "Lower is better.",
    "correlation": "How closely predictions track the real values, from -1 to 1. "
    "Higher is better.",
}


def lower_is_better(metric_id: str) -> bool:
    """True iff a *smaller* value of ``metric_id`` is the better model (rmse/mae).

    The single predicate the selector/ranker (executor) and the metric-direction
    metadata read; unknown ids default to higher-is-better."""
    return metric_id in LOWER_IS_BETTER

#: The full set of canonical ids the ``ExperimentPlan`` schema may contain (union of
#: both tasks). Task-appropriateness is enforced separately at plan validation.
ALL_METRIC_IDS: tuple[str, ...] = tuple(WEKA_FIELD.keys())

#: Common LLM/human aliases -> canonical id (checked case-insensitively, after
#: stripping spaces/hyphens/underscores). Kept explicit so the mapping is auditable.
#: Everything here maps to a WEKA-backed metric; ids WEKA can't produce as a single
#: number (auc, roc_auc, aggregate precision/recall) are intentionally absent so they
#: normalise to None and are rejected.
_ALIASES: dict[str, str] = {
    # classification
    "accuracy": "accuracy",
    "acc": "accuracy",
    "f1": "f1",
    "f1score": "f1",
    "fmeasure": "f1",
    "weightedf1": "f1",
    "weightedfmeasure": "f1",
    "kappa": "kappa",
    "cohenskappa": "kappa",
    # regression
    "rmse": "rmse",
    "rootmeansquarederror": "rmse",
    "mse": "rmse",  # WEKA reports RMSE; use it as the error signal
    "meansquarederror": "rmse",
    "mae": "mae",
    "meanabsoluteerror": "mae",
    "correlation": "correlation",
    "correlationcoefficient": "correlation",
    "r": "correlation",
    "r2": "correlation",
    "r²": "correlation",
    "rsquared": "correlation",
}


def approved_metrics(task_type: TaskType) -> list[str]:
    """The canonical metric ids an agent may choose for ``task_type``."""
    return list(METRICS_BY_TASK[task_type].keys())


def _key(name: str) -> str:
    """Fold a metric name to its alias-lookup key: lowercase, no spaces/-/_ (keep ²)."""
    return name.strip().lower().replace(" ", "").replace("-", "").replace("_", "")


def normalize_metric(name: str, task_type: TaskType) -> str | None:
    """Map a free-text metric name to its canonical id for ``task_type``, or None.

    Case/alias-insensitive (``"F1-score"`` -> ``"f1"``, ``"R²"`` -> ``"correlation"``).
    Returns None when the name does not resolve to a WEKA-backed metric that is valid
    for the task (e.g. ``"auc"``, or a regression metric requested for classification)
    — the caller rejects it with a clear message.
    """
    canonical = _ALIASES.get(_key(name))
    if canonical is None:
        return None
    if canonical not in METRICS_BY_TASK[task_type]:
        return None
    return canonical


def weka_field(metric_id: str) -> str | None:
    """The WEKA evaluate field a canonical metric id reads (or None if unknown)."""
    return WEKA_FIELD.get(metric_id)
