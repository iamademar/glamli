"""Approved-metric registry tests (the WEKA-anchored vocabulary).

Pure unit tests — no DB, no WEKA. Cover normalisation of the LLM's free-text metric
names to canonical ids, rejection of metrics WEKA can't produce, task-mismatch
rejection, and the id -> WEKA field mapping the executor relies on.
"""

from __future__ import annotations

import pytest

from app.agents import metrics as m


@pytest.mark.parametrize(
    "name,canonical",
    [
        ("f1", "f1"),
        ("F1", "f1"),
        ("F1-score", "f1"),
        ("F1 Score", "f1"),
        ("weighted_f1", "f1"),
        ("weightedFMeasure", "f1"),
        ("Accuracy", "accuracy"),
        ("kappa", "kappa"),
    ],
)
def test_normalizes_classification_aliases(name, canonical):
    assert m.normalize_metric(name, "classification") == canonical


@pytest.mark.parametrize(
    "name,canonical",
    [
        ("rmse", "rmse"),
        ("RMSE", "rmse"),
        ("mse", "rmse"),  # WEKA reports RMSE; mse folds onto it
        ("mae", "mae"),
        ("R²", "correlation"),
        ("r2", "correlation"),
        ("r_squared", "correlation"),
        ("correlation_coefficient", "correlation"),
    ],
)
def test_normalizes_regression_aliases(name, canonical):
    assert m.normalize_metric(name, "regression") == canonical


@pytest.mark.parametrize("name", ["auc", "roc_auc", "precision", "recall"])
def test_rejects_metrics_weka_cannot_produce_as_a_single_number(name):
    # These are per-class or unavailable in WEKA's evaluate output → not choosable.
    assert m.normalize_metric(name, "classification") is None


def test_rejects_task_mismatch():
    # A classification metric requested for a regression task normalises to None.
    assert m.normalize_metric("accuracy", "regression") is None
    assert m.normalize_metric("rmse", "classification") is None


def test_approved_sets_are_weka_backed():
    assert m.approved_metrics("classification") == ["accuracy", "f1", "kappa"]
    assert m.approved_metrics("regression") == ["rmse", "mae", "correlation"]


def test_weka_field_mapping_matches_the_java_api_fields():
    # These must equal EvaluationService.summarize's top-level field names, or the
    # executor reads None and can't rank models.
    assert m.weka_field("accuracy") == "accuracy"
    assert m.weka_field("f1") == "weightedFMeasure"
    assert m.weka_field("kappa") == "kappa"
    assert m.weka_field("rmse") == "rmse"
    assert m.weka_field("mae") == "mae"
    assert m.weka_field("correlation") == "correlationCoefficient"


def test_every_approved_id_has_a_weka_field():
    for task in ("classification", "regression"):
        for mid in m.approved_metrics(task):
            assert m.weka_field(mid) is not None


def test_lower_is_better_only_for_error_metrics():
    assert "rmse" in m.LOWER_IS_BETTER
    assert "mae" in m.LOWER_IS_BETTER
    assert "accuracy" not in m.LOWER_IS_BETTER
    assert "correlation" not in m.LOWER_IS_BETTER


def test_lower_is_better_predicate_matches_the_set():
    assert m.lower_is_better("rmse") is True
    assert m.lower_is_better("mae") is True
    assert m.lower_is_better("accuracy") is False
    # An unknown id defaults to higher-is-better.
    assert m.lower_is_better("something-new") is False


def test_labels_and_descriptions_cover_exactly_the_approved_ids():
    # A metric id missing from either map would render the raw id / a blank explanation
    # in the Setup editor — pin both maps to the full canonical set. (The frontend twin,
    # planLabels.METRIC_LABELS / METRIC_DESCRIPTIONS, mirrors this by convention.)
    ids = set(m.ALL_METRIC_IDS)
    assert set(m.METRIC_LABELS) == ids
    assert set(m.METRIC_DESCRIPTIONS) == ids


def test_labels_and_descriptions_are_non_empty():
    for mid in m.ALL_METRIC_IDS:
        assert m.METRIC_LABELS[mid].strip()
        assert m.METRIC_DESCRIPTIONS[mid].strip()
