"""Approved model registry: semantic id → WEKA class (master §5.4, §10.3).

The Experiment Planner agent only ever emits *semantic* model ids from the closed
map below, and the backend resolves each to an approved WEKA implementation. The
LLM never supplies a raw WEKA class name or a command-line option (master §5.4):
the closed map below is the only surface, so an agent cannot invent an algorithm
or reach an unvetted one.

The backend itself does supply one narrow class of option — see
:func:`performance_options` and its PERFORMANCE-ONLY invariant. Those flags change how
fast a model is built, never what it learns, so the "defaults, none tuned" guarantee the
Model Card makes to participants still holds.

The map is split by task type because the right concrete model differs — not just
for the original 4 ids (``linear_model`` is logistic regression for classification
but linear regression for regression; the interpretable tree is J48 vs M5P), but
because several WEKA classifiers only handle one kind of class attribute (e.g.
``NaiveBayes``/``JRip``/``OneR`` are nominal-only; ``SMOreg``/``M5Rules``/
``AdditiveRegression`` are their numeric-class counterparts). Every class below was
checked against the live weka-api's ``/algorithms`` listing (WEKA 3.9.6) and against
documented ``Capabilities`` (nominal vs numeric class support) before being added.

:func:`validate_against_algorithms` resolves the master-plan open question (plan 04
§3): every class named here must actually be offered by ``weka_list_algorithms``.
Call it once at startup against a live weka-mcp; a mismatch is a configuration
error to surface loudly, not at participant time.

A few ids are additionally *dataset-conditional* (:data:`MODEL_CONSTRAINTS`): the
class is approved, but WEKA's ``Capabilities`` reject some datasets (``SGD``/
``VotedPerceptron`` handle only two-class targets; ``NaiveBayesMultinomial`` needs
non-negative numeric inputs). The Setup catalog greys those out with a reason and
plan validation rejects them for an incompatible dataset, instead of letting a
participant queue a candidate guaranteed to fail at train time.

Deliberately EXCLUDED from the registry — do not add without a design change:
``Stacking``, ``Vote``, ``MultiScheme`` and ``CVParameterSelection``. At library
defaults they wrap ``ZeroR``, so untuned they can only tie the baseline; making them
meaningful requires configuring sub-classifiers, which would falsify the Model
Card's participant-facing claim that "hyperparameters are always the library's
defaults — none were tuned". Two more are out for infrastructure reasons (both
verified against the live weka-api, 2026-07): ``IsotonicRegression`` is not offered
by its ``/algorithms`` listing (startup validation would fail), and
``GaussianProcesses`` trains but then dies persisting the model ("failed to persist
model: no.uib.cipr.matrix.UpperSPDDenseMatrix" — weka-api cannot serialise its MTJ
matrix), so every run of it would end as a failed candidate.
"""

from __future__ import annotations

from typing import Literal

from app.config import settings

TaskType = Literal["classification", "regression"]
#: Advisory only past the original 4 — the registry has grown large enough that a
#: fully exhaustive Literal offers little extra safety over the runtime membership
#: checks in :func:`resolve`/:func:`approved_ids`, but it still documents the set.
SemanticModelId = Literal[
    "baseline",
    "interpretable_tree",
    "linear_model",
    "ensemble",
    "naive_bayes",
    "bayes_net",
    "support_vector",
    "nearest_neighbor",
    "rule_based",
    "one_rule",
    "decision_table",
    "random_tree",
    "fast_tree",
    "boosted_trees",
    "bagged_trees",
    "neural_network",
    "partial_rules",
    "logistic_tree",
    "decision_stump",
    "kstar",
    "locally_weighted",
    "simple_logistic",
    "logit_boost",
    "random_committee",
    "random_subspace",
    "streaming_tree",
    "one_vs_rest",
    "stochastic_gradient",
    "voted_perceptron",
    "multinomial_bayes",
]

#: The frozen, approved map (master §5.4, extended). Pinned by
#: ``settings.tool_policy_version`` / the run manifest's modelRegistryVersion. The
#: original 4 ids' WEKA classes are unchanged (already-persisted plans reference
#: them); everything else is additive.
APPROVED_MODELS: dict[str, dict[str, str]] = {
    "classification": {
        "baseline": "weka.classifiers.rules.ZeroR",
        "interpretable_tree": "weka.classifiers.trees.J48",
        "linear_model": "weka.classifiers.functions.Logistic",
        "ensemble": "weka.classifiers.trees.RandomForest",
        "naive_bayes": "weka.classifiers.bayes.NaiveBayes",
        "bayes_net": "weka.classifiers.bayes.BayesNet",
        "support_vector": "weka.classifiers.functions.SMO",
        "nearest_neighbor": "weka.classifiers.lazy.IBk",
        "rule_based": "weka.classifiers.rules.JRip",
        "one_rule": "weka.classifiers.rules.OneR",
        "decision_table": "weka.classifiers.rules.DecisionTable",
        "random_tree": "weka.classifiers.trees.RandomTree",
        "fast_tree": "weka.classifiers.trees.REPTree",
        "boosted_trees": "weka.classifiers.meta.AdaBoostM1",
        "bagged_trees": "weka.classifiers.meta.Bagging",
        "neural_network": "weka.classifiers.functions.MultilayerPerceptron",
        "partial_rules": "weka.classifiers.rules.PART",
        "logistic_tree": "weka.classifiers.trees.LMT",
        "decision_stump": "weka.classifiers.trees.DecisionStump",
        "kstar": "weka.classifiers.lazy.KStar",
        "locally_weighted": "weka.classifiers.lazy.LWL",
        "simple_logistic": "weka.classifiers.functions.SimpleLogistic",
        "logit_boost": "weka.classifiers.meta.LogitBoost",
        "random_committee": "weka.classifiers.meta.RandomCommittee",
        "random_subspace": "weka.classifiers.meta.RandomSubSpace",
        "streaming_tree": "weka.classifiers.trees.HoeffdingTree",
        # At defaults this wraps Logistic in a one-vs-rest scheme — approved because
        # the wrapped default is itself an approved class, unlike Stacking/Vote.
        "one_vs_rest": "weka.classifiers.meta.MultiClassClassifier",
        # Dataset-conditional (MODEL_CONSTRAINTS): two-class targets only.
        "stochastic_gradient": "weka.classifiers.functions.SGD",
        "voted_perceptron": "weka.classifiers.functions.VotedPerceptron",
        # Dataset-conditional (MODEL_CONSTRAINTS): non-negative numeric inputs only.
        "multinomial_bayes": "weka.classifiers.bayes.NaiveBayesMultinomial",
    },
    "regression": {
        "baseline": "weka.classifiers.rules.ZeroR",
        "linear_model": "weka.classifiers.functions.LinearRegression",
        "interpretable_tree": "weka.classifiers.trees.M5P",
        "ensemble": "weka.classifiers.trees.RandomForest",
        "support_vector": "weka.classifiers.functions.SMOreg",
        "nearest_neighbor": "weka.classifiers.lazy.IBk",
        "rule_based": "weka.classifiers.rules.M5Rules",
        "random_tree": "weka.classifiers.trees.RandomTree",
        "fast_tree": "weka.classifiers.trees.REPTree",
        "boosted_trees": "weka.classifiers.meta.AdditiveRegression",
        "bagged_trees": "weka.classifiers.meta.Bagging",
        "neural_network": "weka.classifiers.functions.MultilayerPerceptron",
        # The numeric-class counterpart of OneR: one model on the single best column
        # (same per-task-type split as linear_model / rule_based above).
        "one_rule": "weka.classifiers.functions.SimpleLinearRegression",
        "decision_table": "weka.classifiers.rules.DecisionTable",
        "decision_stump": "weka.classifiers.trees.DecisionStump",
        "kstar": "weka.classifiers.lazy.KStar",
        "locally_weighted": "weka.classifiers.lazy.LWL",
        "random_committee": "weka.classifiers.meta.RandomCommittee",
        "random_subspace": "weka.classifiers.meta.RandomSubSpace",
    },
}

#: Structural WEKA-package family for each semantic id, independent of task type
#: (both task-type tables agree on every id they share). Drives the Setup custom
#: model browser's filter chips — a structural fact about the classifier, not a
#: judgment call, so it lives next to the registry rather than in the frontend.
MODEL_FAMILIES: dict[str, Literal["tree", "linear", "bayes", "rules", "ensemble", "lazy"]] = {
    "baseline": "rules",
    "interpretable_tree": "tree",
    "linear_model": "linear",
    "ensemble": "ensemble",
    "naive_bayes": "bayes",
    "bayes_net": "bayes",
    "support_vector": "linear",
    "nearest_neighbor": "lazy",
    "rule_based": "rules",
    "one_rule": "rules",
    "decision_table": "rules",
    "random_tree": "tree",
    "fast_tree": "tree",
    "boosted_trees": "ensemble",
    "bagged_trees": "ensemble",
    "neural_network": "linear",
    "partial_rules": "rules",
    "logistic_tree": "tree",
    "decision_stump": "tree",
    "kstar": "lazy",
    "locally_weighted": "lazy",
    "simple_logistic": "linear",
    "logit_boost": "ensemble",
    "random_committee": "ensemble",
    "random_subspace": "ensemble",
    "streaming_tree": "tree",
    # meta package, but at defaults it IS one-vs-rest Logistic — participants should
    # find it beside the linear models, not the ensembles.
    "one_vs_rest": "linear",
    "stochastic_gradient": "linear",
    "voted_perceptron": "linear",
    "multinomial_bayes": "bayes",
}

#: Dataset-conditional eligibility constraints, keyed by semantic id. Everything in
#: :data:`APPROVED_MODELS` is *approved*; a few ids are additionally only *eligible*
#: on datasets their WEKA ``Capabilities`` accept. Two constraint kinds exist:
#:
#: - ``binary_target`` — the class must handle only two-class nominal targets
#:   (``SGD``'s hinge loss and ``VotedPerceptron`` are binary-only in WEKA 3.9.6).
#: - ``count_inputs`` — every input column must be numeric and non-negative
#:   (``NaiveBayesMultinomial`` models inputs as counts and rejects nominal
#:   attributes and negative values).
#:
#: The registry stays pure data: interpreting a constraint against a real dataset
#: (attribute types, nominal value counts, summary minima) happens in
#: ``experiment_plan_service``, which owns the Dataset row. An id absent from this
#: map is unconditionally eligible — the pre-existing behaviour for the whole
#: registry, so this is purely additive.
ModelConstraint = Literal["binary_target", "count_inputs"]
MODEL_CONSTRAINTS: dict[str, ModelConstraint] = {
    "stochastic_gradient": "binary_target",
    "voted_perceptron": "binary_target",
    "multinomial_bayes": "count_inputs",
}

#: Participant-facing reason shown on a greyed-out Setup option (and echoed in the
#: validation error if a plan names an ineligible id anyway). Plain language, same
#: voice as the executor's MODEL_DESCRIPTIONS.
CONSTRAINT_REASONS: dict[ModelConstraint, str] = {
    "binary_target": "Only works when the target has exactly two categories.",
    "count_inputs": "Only works when every input column is a non-negative number "
    "(count-style data).",
}


def constraint_for(model_id: str) -> ModelConstraint | None:
    """The dataset-conditional constraint on ``model_id``, or None (most ids)."""
    return MODEL_CONSTRAINTS.get(model_id)


def ineligibility_reason(
    model_id: str,
    *,
    target_class_count: int | None,
    inputs_are_counts: bool,
) -> str | None:
    """Why ``model_id`` cannot run on a dataset with these facts — None if it can.

    ``target_class_count`` is the number of nominal values of the target column
    (None when unknown, e.g. a numeric target or a schema without ``values``);
    ``inputs_are_counts`` is whether every non-target column is numeric and, where
    the stored summary knows a minimum, non-negative. Unknown facts fail closed —
    a model we cannot prove eligible is greyed out rather than queued to fail.
    """
    constraint = MODEL_CONSTRAINTS.get(model_id)
    if constraint is None:
        return None
    if constraint == "binary_target" and target_class_count == 2:
        return None
    if constraint == "count_inputs" and inputs_are_counts:
        return None
    return CONSTRAINT_REASONS[constraint]


#: WEKA classes that accept ``-num-slots`` (build the ensemble on N threads).
#:
#: Keyed by WEKA *class*, not semantic id, because the flag is a property of the
#: algorithm rather than the semantic slot: ``ensemble`` resolves to RandomForest in
#: *both* task tables above, and — critically — the sibling ensemble ids do NOT all
#: accept the same flags. Verified against the WEKA 3.9.6 jar: RandomForest and Bagging
#: accept ``-num-slots``; ``AdaBoostM1`` and ``AdditiveRegression`` REJECT it
#: ("Illegal options: -num-slots"), which weka-api surfaces as HTTP 400
#: INVALID_ALGORITHM — so listing them here would fail every ``boosted_trees``
#: candidate on every run. ``MODEL_FAMILIES`` calls all four "ensemble"; that grouping
#: is the wrong key for this.
#:
#: *** INVARIANT — PERFORMANCE-ONLY. ***
#: Every option produced here MUST affect only *execution strategy* — never the
#: hypothesis space, the fitted parameters, or the predictions. ``-num-slots`` sets the
#: thread count used to build the ensemble; each tree is still grown from the same
#: bootstrap sample with the same RNG seed, so the trained model is identical to the one
#: WEKA's defaults produce, only built faster. That is what keeps
#: ``model_card_service``'s participant-facing claim — "Hyperparameters are always the
#: library's defaults — none were tuned" — TRUE. Do NOT add a behavioural flag here
#: (``-I`` numTrees, ``-K`` numFeatures, ``-M`` minInstances); doing so silently makes
#: that sentence a lie. ``test_performance_options_are_execution_only`` enforces this.
#:
#: Deliberately a parallel sidecar map (the ``MODEL_FAMILIES`` idiom) rather than a
#: widening of ``APPROVED_MODELS``, whose ``dict[str, dict[str, str]]`` shape is relied
#: on by :func:`resolve` / :func:`resolve_all` / :func:`all_weka_classes`.
#: RandomCommittee and RandomSubSpace were verified against the live weka-api
#: (POST /train with ``options: ["-num-slots", "2"]`` → 201, 2026-07) before being
#: added — per the AdaBoostM1 lesson above, an unverified entry here fails every run
#: of that model.
_MULTITHREADED_CLASSES: frozenset[str] = frozenset(
    {
        "weka.classifiers.trees.RandomForest",
        "weka.classifiers.meta.Bagging",
        "weka.classifiers.meta.RandomCommittee",
        "weka.classifiers.meta.RandomSubSpace",
    }
)

#: The only flag :func:`performance_options` may ever emit (see the invariant above).
_PERFORMANCE_FLAG = "-num-slots"


def performance_options(weka_class: str) -> list[str]:
    """Performance-only WEKA CLI options for ``weka_class`` — empty if it takes none.

    Read at call time (not frozen into a module-level literal) so a
    ``WEKA_EXECUTION_SLOTS`` override cannot desync from an import-time snapshot.

    Deliberately *not* named ``model_options``: ``experiment_plan_service.model_options``
    and ``executor.model_catalog`` already mean "the models a user may pick", which this
    is not.
    """
    if weka_class not in _MULTITHREADED_CLASSES:
        return []
    return [_PERFORMANCE_FLAG, str(settings.weka_execution_slots)]


#: The three fixed preset slots the Experiment Planner proposes alongside its single
#: top recommendation (see ``ModelPresetOffer`` in glamli_contracts.agents).
PRESET_NAMES: tuple[str, ...] = (
    "recommended_starter",
    "explainability_first",
    "accuracy_oriented",
)

#: Static fallback preset compositions, used only when the LLM's proposed
#: ``model_presets`` fails validation (missing/duplicate names, off-registry ids,
#: an empty preset). Keeps the Setup UI's preset picker meaningful even when the
#: LLM response is malformed, instead of failing the whole plan proposal.
DEFAULT_PRESETS: dict[str, dict[str, list[str]]] = {
    "classification": {
        "recommended_starter": ["baseline", "interpretable_tree", "linear_model", "ensemble"],
        "explainability_first": [
            "baseline",
            "interpretable_tree",
            "one_rule",
            "rule_based",
            "naive_bayes",
        ],
        "accuracy_oriented": [
            "baseline",
            "ensemble",
            "boosted_trees",
            "bagged_trees",
            "support_vector",
        ],
    },
    "regression": {
        "recommended_starter": ["baseline", "interpretable_tree", "linear_model", "ensemble"],
        "explainability_first": ["baseline", "interpretable_tree", "rule_based", "linear_model"],
        "accuracy_oriented": [
            "baseline",
            "ensemble",
            "boosted_trees",
            "bagged_trees",
            "support_vector",
        ],
    },
}

#: Default one-line descriptions paired with :data:`DEFAULT_PRESETS`, used for the
#: same fallback path.
DEFAULT_PRESET_DESCRIPTIONS: dict[str, str] = {
    "recommended_starter": "Best first run for beginners. Checks whether learning happened "
    "without running too many models.",
    "explainability_first": "Prioritises models that are easier to inspect, explain, and "
    "discuss with a non-technical user.",
    "accuracy_oriented": "Tests stronger models that may perform better, but may be harder "
    "to interpret.",
}


class UnknownModelId(ValueError):
    """An agent emitted a semantic model id that is not in the approved map."""


def approved_ids(task_type: TaskType) -> list[str]:
    """The semantic ids an agent may choose for ``task_type``."""
    return list(APPROVED_MODELS[task_type].keys())


def family(model_id: str) -> str:
    """The structural WEKA-package family for ``model_id`` (``"other"`` if unknown)."""
    return MODEL_FAMILIES.get(model_id, "other")


def normalize_id(task_type: TaskType, model_id: str) -> str:
    """Best-effort recovery for an LLM answer that leaked a raw WEKA class name
    (or a case/whitespace variant) instead of the approved semantic id.

    The planner prompt shows the model BOTH the approved semantic ids and, for
    grounding, the live ``weka_list_algorithms`` output (raw classpaths like
    ``weka.classifiers.functions.Logistic``) — a larger, more textually similar
    vocabulary than in the original 4-id registry, so a slip (e.g. ``"logistic"``
    instead of ``"linear_model"``) is a known failure mode rather than a hard
    validation error. Recognises three shapes for each approved class: the full
    dotted classpath, its bare class name, and that class name lowercased —
    all derived from :data:`APPROVED_MODELS`, so this can never drift out of sync
    with the registry. Returns ``model_id`` unchanged if it doesn't match any of
    these (including if it's already a valid semantic id) — callers still run it
    through :func:`resolve`/:func:`approved_ids` for the real validation.
    """
    table = APPROVED_MODELS[task_type]
    if model_id in table:
        return model_id
    needle = model_id.strip().lower()
    for semantic_id, weka_class in table.items():
        bare = weka_class.rsplit(".", 1)[-1]
        if needle in (weka_class.lower(), bare.lower()):
            return semantic_id
    return model_id


def normalize_ids(task_type: TaskType, model_ids: list[str]) -> list[str]:
    """:func:`normalize_id` applied to a whole list, order preserved."""
    return [normalize_id(task_type, m) for m in model_ids]


def resolve(task_type: TaskType, semantic_id: str) -> str:
    """Map a semantic id to its approved WEKA class for ``task_type``.

    Raises :class:`UnknownModelId` if the id is not approved — the executor must
    never run a class the registry did not vet (master §5.5).
    """
    table = APPROVED_MODELS[task_type]
    try:
        return table[semantic_id]
    except KeyError as exc:
        raise UnknownModelId(
            f"{semantic_id!r} is not an approved model for {task_type}; "
            f"allowed: {sorted(table)}"
        ) from exc


def resolve_all(task_type: TaskType, semantic_ids: list[str]) -> dict[str, str]:
    """Resolve a planner's list of semantic ids; raises on the first unknown."""
    return {sid: resolve(task_type, sid) for sid in semantic_ids}


def all_weka_classes() -> set[str]:
    """Every distinct WEKA class the registry can produce, across task types."""
    return {cls for table in APPROVED_MODELS.values() for cls in table.values()}


def validate_against_algorithms(available_classes: set[str]) -> list[str]:
    """Return the approved classes NOT present in ``available_classes``.

    ``available_classes`` is the set of class names reported by
    ``weka_list_algorithms``. An empty return means every approved model resolves
    to a real, offered WEKA classifier (the plan-04 acceptance criterion). A
    non-empty return is a configuration error: the registry references a class
    WEKA does not offer.
    """
    return sorted(all_weka_classes() - available_classes)
