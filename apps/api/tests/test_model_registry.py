"""Approved model registry tests (master §5.4, §10.3; plan 04 §3).

Pure unit tests — no DB, no WEKA. Cover semantic-id resolution, rejection of
unapproved ids, and the validate-against-algorithms check that resolves the
master-plan open question.
"""

from __future__ import annotations

import pytest

from app.agents import model_registry as mr


@pytest.mark.parametrize("task_type", ["classification", "regression"])
def test_every_semantic_id_resolves_to_a_weka_class(task_type):
    for sid in mr.approved_ids(task_type):
        cls = mr.resolve(task_type, sid)
        assert cls.startswith("weka.classifiers.")


def test_linear_model_differs_by_task_type():
    # Logistic for classification, LinearRegression for regression (master §5.4).
    assert mr.resolve("classification", "linear_model").endswith("Logistic")
    assert mr.resolve("regression", "linear_model").endswith("LinearRegression")


def test_unknown_semantic_id_is_rejected():
    with pytest.raises(mr.UnknownModelId):
        mr.resolve("classification", "deep_neural_net")


def test_resolve_all_raises_on_first_unknown():
    with pytest.raises(mr.UnknownModelId):
        mr.resolve_all("classification", ["baseline", "not_a_model"])


def test_validate_against_algorithms_flags_missing_classes():
    # If WEKA offers nothing, every approved class is reported missing.
    missing = mr.validate_against_algorithms(set())
    assert set(missing) == mr.all_weka_classes()


def test_validate_against_algorithms_passes_when_all_present():
    # The plan-04 acceptance criterion: every approved class is offered by WEKA.
    assert mr.validate_against_algorithms(mr.all_weka_classes()) == []


# --- normalize_id: recovery for a leaked raw WEKA class name --------------------

@pytest.mark.parametrize(
    "leaked,expected",
    [
        ("logistic", "linear_model"),
        ("Logistic", "linear_model"),
        ("weka.classifiers.functions.Logistic", "linear_model"),
        ("j48", "interpretable_tree"),
        ("J48", "interpretable_tree"),
        ("weka.classifiers.trees.J48", "interpretable_tree"),
        ("randomforest", "ensemble"),
        ("RandomForest", "ensemble"),
    ],
)
def test_normalize_id_recovers_common_raw_classname_slips(leaked, expected):
    assert mr.normalize_id("classification", leaked) == expected


def test_normalize_id_is_a_noop_for_a_valid_semantic_id():
    assert mr.normalize_id("classification", "linear_model") == "linear_model"


def test_normalize_id_leaves_a_truly_unknown_id_unchanged():
    # Not a recognisable classpath fragment — normalize_id doesn't invent a mapping;
    # the caller's downstream resolve()/approved_ids() check still rejects it.
    assert mr.normalize_id("classification", "totally_unknown") == "totally_unknown"


def test_normalize_id_is_task_type_aware():
    # "linearregression" is the regression linear_model's class, not classification's.
    assert mr.normalize_id("regression", "linearregression") == "linear_model"
    assert mr.normalize_id("classification", "linearregression") == "linearregression"


def test_normalize_ids_preserves_order_and_normalizes_each_entry():
    assert mr.normalize_ids(
        "classification", ["logistic", "baseline", "J48"]
    ) == ["linear_model", "baseline", "interpretable_tree"]


# --- copy parity: every approved id must have participant-facing copy -------------
#
# MODEL_LABELS / MODEL_DESCRIPTIONS misses were previously silent (model_catalog falls
# back to the raw id / an empty string), so raw ids like "gradient_boosting" could leak
# into the leaderboard. These tests turn a missed entry into a CI failure.

def _all_semantic_ids() -> set[str]:
    return {sid for table in mr.APPROVED_MODELS.values() for sid in table}


#: Keep in sync with REGISTRY_MODEL_ID_COUNT in the frontend twin
#: apps/web/src/features/setup/__tests__/planLabels.test.ts — the two pinned counts
#: are how the backend copy maps and the frontend copy maps stay in step (the
#: study-events parity-count pattern).
REGISTRY_MODEL_ID_COUNT = 30


def test_registry_pinned_id_count():
    assert len(_all_semantic_ids()) == REGISTRY_MODEL_ID_COUNT


def test_every_semantic_id_has_label_and_description():
    from app.services.executor import MODEL_DESCRIPTIONS, MODEL_LABELS

    ids = _all_semantic_ids()
    assert ids - set(MODEL_LABELS) == set()
    assert ids - set(MODEL_DESCRIPTIONS) == set()
    # And no orphaned copy for ids the registry no longer has.
    assert set(MODEL_LABELS) - ids == set()
    assert set(MODEL_DESCRIPTIONS) - ids == set()


def test_every_semantic_id_has_a_family():
    # Duplicates the assertion in test_experiment_plans (family != "other") at the
    # registry level, so a missed MODEL_FAMILIES entry fails next to the map itself.
    for sid in _all_semantic_ids():
        assert mr.family(sid) != "other", sid


# --- dataset-conditional constraints (MODEL_CONSTRAINTS) --------------------------

def test_unconstrained_ids_are_always_eligible():
    assert mr.constraint_for("ensemble") is None
    assert (
        mr.ineligibility_reason(
            "ensemble", target_class_count=None, inputs_are_counts=False
        )
        is None
    )


@pytest.mark.parametrize("model_id", ["stochastic_gradient", "voted_perceptron"])
def test_binary_target_models_need_exactly_two_classes(model_id):
    ok = mr.ineligibility_reason(
        model_id, target_class_count=2, inputs_are_counts=False
    )
    assert ok is None
    for count in (3, 1, None):  # multiclass, degenerate, unknown — all fail closed
        reason = mr.ineligibility_reason(
            model_id, target_class_count=count, inputs_are_counts=False
        )
        assert reason == mr.CONSTRAINT_REASONS["binary_target"]


def test_multinomial_bayes_needs_count_inputs():
    assert (
        mr.ineligibility_reason(
            "multinomial_bayes", target_class_count=2, inputs_are_counts=True
        )
        is None
    )
    reason = mr.ineligibility_reason(
        "multinomial_bayes", target_class_count=2, inputs_are_counts=False
    )
    assert reason == mr.CONSTRAINT_REASONS["count_inputs"]


def test_constrained_ids_are_all_approved():
    # A constraint on an id the registry doesn't offer would be dead config.
    assert set(mr.MODEL_CONSTRAINTS) <= _all_semantic_ids()
