"""Round-trip test for every agent contract: construct a valid instance, dump to
JSON, validate it back, and assert equality. This is the Plan 01 acceptance test
for packages/contracts — it proves each schema is internally consistent and
serialisable (the property the persistence layer and OpenAPI projection rely on).
"""

from __future__ import annotations

import glamli_contracts as c
import pytest

# One valid instance per model. Kept minimal but schema-complete.
SAMPLES: dict[type, dict] = {
    c.LeakageReason: {
        "column": "account_closed_date",
        "grounded": "A date column that is empty for most rows.",
        "grounded_source": "values",
        "theorized": "This is only populated after a customer has already churned.",
    },
    c.ProblemSpecification: {
        "business_goal": "Predict customer churn",
        "task_type": "classification",
        "target_column": "churned",
        "prediction_unit": "customer",
        "positive_class": "yes",
        "success_priority": "catch_more_positive_cases",
        "possible_leakage_columns": ["account_closed_date"],
        "possible_leakage_reasons": [
            {
                "column": "account_closed_date",
                "grounded": "A date column that is empty for most rows.",
                "grounded_source": "values",
                "theorized": "This is only populated after a customer has already churned.",
            },
        ],
        "assumptions": ["one row per customer"],
        "clarification_required": False,
        "clarification_question": None,
    },
    c.EdaChecklistFacts: {
        "row_meaning": "One row appears to be one customer account.",
        "likely_target": "churned",
        "special_values": ["`last_contact_days` uses -1 to mean the customer was never contacted."],
        "fields_needing_interpretation": ["`plan_code` — internal code whose meaning needs your knowledge."],
    },
    c.EdaChecklistItem: {
        "key": "contents",
        "question": "What information is in the dataset?",
        "facts": ["7,043 records and 21 fields.", "One row appears to be one customer account."],
        "attention": False,
        "link": "overview",
    },
    c.EdaChecklist: {
        "version": 1,
        "dataset_id": "dataset_123",
        "file_name": "churn.csv",
        "intro": "Before building a model, let's understand `churn.csv` by answering four questions.",
        "items": [
            {
                "key": "contents",
                "question": "What information is in the dataset?",
                "facts": ["7,043 records and 21 fields."],
                "attention": False,
                "link": "overview",
            },
            {
                "key": "trust",
                "question": "Is the data quality good?",
                "facts": ["11 missing values in `total_charges`."],
                "attention": True,
                "link": "preview",
            },
        ],
    },
    c.PreprocessingReason: {
        "step": "impute_missing",
        "reason": "Some rows are missing values, so we fill them first.",
    },
    c.ModelPresetOffer: {
        "name": "explainability_first",
        "model_ids": ["baseline", "interpretable_tree", "naive_bayes"],
        "description": "Every model here can be explained as a short set of rules.",
    },
    c.ExperimentPlan: {
        "task_type": "classification",
        "target_column": "churned",
        "excluded_columns": ["customer_id"],
        "preprocessing_steps": ["impute_missing", "one_hot_encode"],
        "preprocessing_rationale": [
            {"step": "impute_missing", "reason": "Some rows are missing values, so we fill them first."},
            {"step": "one_hot_encode", "reason": "Text categories need to become numbers models can use."},
        ],
        "candidate_model_ids": ["baseline", "interpretable_tree", "ensemble"],
        "model_presets": [
            {
                "name": "recommended_starter",
                "model_ids": ["baseline", "interpretable_tree", "ensemble"],
                "description": "Checks whether learning happened without running too many models.",
            },
            {
                "name": "explainability_first",
                "model_ids": ["baseline", "interpretable_tree", "naive_bayes"],
                "description": "Every model here can be explained as a short set of rules.",
            },
            {
                "name": "accuracy_oriented",
                "model_ids": ["baseline", "ensemble", "boosted_trees"],
                "description": "Tests stronger models that may perform better, but may be harder to interpret.",
            },
        ],
        "evaluation_method": "cross_validation",
        "primary_metric": "f1",
        "secondary_metrics": ["accuracy", "kappa"],
        "rationale": "F1 suits the imbalanced positive class",
        "limitations": ["small minority class"],
        "requires_user_confirmation": True,
    },
    c.CandidateResult: {
        "model_id": "interpretable_tree",
        "model_label": "Decision tree",
        "primary_metric_value": 0.81,
        "secondary_metrics": {"accuracy": 0.86},
        "cv_variation": {
            "metric": "accuracy",
            "folds": 10,
            "scores": [0.78, 0.83, 0.80],
            "mean": 0.81,
            "std": 0.02,
            "min": 0.78,
            "max": 0.83,
        },
        "residual_points": [{"index": 0, "actual": 3.2, "predicted": 3.0, "residual": 0.2}],
    },
    c.ModelReport: {
        "selected_model_id": "ensemble",
        "selected_model_label": "Random forest",
        "primary_metric_name": "f1",
        "primary_metric_value": 0.847,
        "baseline_metric_value": 0.62,
        "candidate_results": [
            {
                "model_id": "ensemble",
                "model_label": "Random forest",
                "primary_metric_value": 0.847,
                "secondary_metrics": {"accuracy": 0.9},
            }
        ],
        "confusion_matrix": [[100, 10], [8, 30]],
        "class_distribution": {"no": 110, "yes": 38},
        "residual_summary": None,
        "feature_ranking": [{"index": 3, "attribute": "duration", "merit": 0.41}],
        "learning_curve": [{"fraction": 1.0, "trainSize": 132, "metric": 0.84}],
        "diagnostics": {"thresholdCurve": {"auc": 0.93, "points": []}},
        "feature_attention": {
            "task_type": "classification",
            "class_labels": ["no", "yes"],
            "focus_class": "yes",
            "base_rates": {"no": 0.743, "yes": 0.257},
            "target_mean": None,
            "features": [
                {
                    "attribute": "duration",
                    "index": 3,
                    "merit": 0.41,
                    "spread_share": None,
                    "bins": [
                        {
                            "label": "Under 2 min",
                            "kind": "numeric",
                            "lo": 0.0,
                            "hi": 120.0,
                            "value": None,
                            "count": 60,
                            "rates": {"no": 0.95, "yes": 0.05},
                            "target_mean": None,
                            "target_iqr": None,
                        }
                    ],
                }
            ],
        },
        "limitations": ["small minority class"],
        "warnings": [],
    },
    c.UserExplanation: {
        "summary": "The model beats the baseline on F1.",
        "what_went_well": ["clear majority-class signal"],
        "limitations": ["weak on the minority class"],
        "appropriate_use": "prioritising follow-up calls",
        "inappropriate_use": "final automated account decisions",
        "suggested_next_action": "review the false negatives",
    },
    c.RecoveryDecision: {
        "diagnosis": "target column has a single class",
        "recovery_action": "ask_user",
        "affected_column": "churned",
        "requires_confirmation": True,
        "user_message": "The outcome column has only one value; pick another target.",
    },
    c.ExpertiseAssessment: {
        "ml_expertise": "intermediate",
        "domain_familiarity": "high",
        "confidence": 0.72,
        "evidence": ["mentioned overfitting correctly"],
        "uncertain_dimensions": [],
        "recommended_language": "moderate_scaffolding",
        "prompt_version": "expertise-v1",
        "language_policy_version": "language-policy-v1",
    },
    c.RubricItemScore: {
        "rubric_id": "pos_03",
        "present": True,
        "impact": 7,
        "evidence_message_ids": ["msg_12", "msg_15"],
    },
    c.SatisfactionAssessment: {
        "positive_items": [
            {"rubric_id": "pos_03", "present": True, "impact": 7, "evidence_message_ids": ["msg_12"]}
        ],
        "negative_items": [
            {"rubric_id": "neg_01", "present": False, "impact": 0, "evidence_message_ids": []}
        ],
        "positive_total": 7,
        "negative_total": 0,
        "sat_score": 7,
        "rubric_version": "satisfaction-rubric-v1",
        "evaluator_prompt_version": "satisfaction-evaluator-v1",
        "evaluator_model_version": "gpt-frozen-v1",
    },
    c.ExploreQuestion: {
        "scope": "column",
        "key": "tenure_months",
        "question": "How will `tenure_months` be used to predict churn?",
    },
    c.ExploreFollowUps: {
        "questions": [
            {
                "scope": "column",
                "key": "tenure_months",
                "question": "How will `tenure_months` be used to predict churn?",
            },
            {
                "scope": "tile",
                "key": "missing",
                "question": "Do the missing values matter for training?",
            },
        ],
    },
    c.TypeQuestions: {
        "questions": [
            "What changes if I use equal-size groups instead of equal-width?",
            "How many groups should tenure_months have?",
        ],
    },
    c.ColumnDescription: {
        "column": "tenure_months",
        "note": "How long the customer has been subscribed.",
    },
    c.ColumnDescriptions: {
        "descriptions": [
            {
                "column": "tenure_months",
                "note": "How long the customer has been subscribed.",
            },
            {"column": "churned", "note": "Whether the customer left."},
        ],
    },
    c.ColumnNarrative: {
        "column": "tenure_months",
        "grounded": "Your notes describe this as months since signup.",
        "grounded_source": "dictionary",
        "theorized": "Longer-tenured customers tend to churn less, so this is likely a strong predictor.",
    },
    c.ColumnNarratives: {
        "narratives": [
            {
                "column": "tenure_months",
                "grounded": "Your notes describe this as months since signup.",
                "grounded_source": "dictionary",
                "theorized": "Longer-tenured customers tend to churn less, so this is likely a strong predictor.",
            },
            {
                "column": "churned",
                "grounded": None,
                "grounded_source": None,
                "theorized": "Whether the customer left — most likely the prediction target.",
            },
        ],
    },
    c.ColumnGroup: {
        "name": "Customer",
        "columns": ["tenure_months", "monthly_charges"],
    },
    c.ColumnGroups: {
        "groups": [
            {"name": "Customer", "columns": ["tenure_months", "monthly_charges"]},
            {"name": "Contract", "columns": ["contract_type"]},
        ],
    },
    c.FeatureExplanation: {
        "column": "tenure_months",
        "treatment_label": "Numeric feature",
        "explanation": "How long the customer has been subscribed. The model reads it as a plain number, so longer tenures can push the prediction in a consistent direction.",
        "example": "12",
    },
    c.FeatureExplanations: {
        "explanations": [
            {
                "column": "tenure_months",
                "treatment_label": "Numeric feature",
                "explanation": "How long the customer has been subscribed, read as a number.",
                "example": "12",
            },
            {
                "column": "churned",
                "treatment_label": "Prediction target",
                "explanation": "Whether the customer left — this is the answer the model learns to predict, not an input.",
                "example": None,
            },
        ],
    },
    c.ModelCardAnswer: {
        "answer": "Decision tree scored f1 = 0.81, beating the baseline's 0.62.",
        "grounded_in": ["primary metric: f1 = 0.81", "baseline f1 = 0.62"],
        "computed": True,
    },
    c.ModelCardVerdict: {
        "status": "recommended",
        "headline": "Beats the baseline and finds most positive cases.",
        "explanation": (
            "It scored higher than the baseline on f1 and its minority-class recall "
            "is solid. Use it as the primary model for this task."
        ),
    },
    c.MinorityRecallStat: {
        "class_label": "yes",
        "recall": 0.38,
        "actual": 45,
        "found": 17,
        "missed": 28,
    },
    c.ModelCard: {
        "verdict": {
            "status": "recommended",
            "headline": "Beats the baseline and finds most positive cases.",
            "explanation": (
                "It scored higher than the baseline on f1 and its minority-class "
                "recall is solid. Use it as the primary model for this task."
            ),
        },
        "minority_class_recall": {
            "class_label": "yes", "recall": 0.38, "actual": 45, "found": 17, "missed": 28,
        },
        "confusion_matrix": [[100, 10], [8, 30]],
        "class_labels": ["no", "yes"],
        "baseline": {
            "answer": "Decision tree scored f1 = 0.81, beating the baseline's 0.62.",
            "grounded_in": ["baseline f1 = 0.62"],
            "computed": True,
        },
        "generalization": {
            "answer": "Evaluated with 10-fold cross-validation, a held-out method.",
            "grounded_in": ["evaluation_method: cross_validation"],
            "computed": True,
        },
        "metric_fit": {
            "answer": "f1 was chosen before training started, matching a classification task.",
            "grounded_in": ["primary_metric: f1"],
            "computed": True,
        },
        "errors": {
            "answer": "The confusion matrix shows most errors are false negatives.",
            "grounded_in": ["confusion matrix: [[100, 10], [8, 30]]"],
            "computed": True,
        },
        "leakage": {
            "answer": "No columns were flagged as possible leakage during setup.",
            "grounded_in": ["possible_leakage_columns: []"],
            "computed": False,
        },
        "features": {
            "answer": "The most informative column was 'duration' (InfoGain 0.41).",
            "grounded_in": ["feature ranking: duration=0.41, contact=0.18"],
            "computed": True,
        },
        "usefulness": {
            "answer": "The score beats the baseline, but whether it clears your bar is a judgment call.",
            "grounded_in": ["primary metric: f1 = 0.81 vs baseline 0.62"],
            "computed": False,
        },
        "documentation": {
            "answer": "The preprocessing steps and evaluation method are persisted and reproducible.",
            "grounded_in": ["preprocessing_steps persisted", "evaluation_method persisted"],
            "computed": False,
        },
        "cv_variation": {
            "answer": "Across 10 folds accuracy ranged 0.87–0.92 (mean 0.90, sd 0.02).",
            "grounded_in": ["fold scores: mean 0.90, sd 0.02, min 0.87, max 0.92"],
            "computed": True,
        },
        "overfitting": {
            "answer": "The learning curve is still climbing at full size — more data may help.",
            "grounded_in": ["learning curve: 0.78 -> 0.84 over 0.25 -> 1.0"],
            "computed": True,
        },
        "feature_ranking": [{"index": 3, "attribute": "duration", "merit": 0.41}],
        "residual_points": None,
        "review_sections": [
            {
                "key": "baseline_vs_simple",
                "title": "Beats a simple baseline?",
                "answer_keys": ["baseline", "metric_fit"],
            },
            {"key": "unseen_data", "title": "Holds up on unseen data?", "answer_keys": ["generalization", "cv_variation"]},
        ],
    },
    c.ReviewSection: {
        "key": "mistakes",
        "title": "What mistakes does it make?",
        "answer_keys": ["errors"],
    },
    c.FeatureRankEntry: {"index": 3, "attribute": "duration", "merit": 0.41},
    c.ResidualPoint: {"index": 0, "actual": 3.2, "predicted": 3.0, "residual": 0.2},
    c.AttentionBin: {
        "label": "Over 4 min",
        "kind": "numeric",
        "lo": 240.0,
        "hi": 600.0,
        "value": None,
        "count": 42,
        "rates": {"no": 0.72, "yes": 0.28},
        "target_mean": None,
        "target_iqr": None,
    },
    c.FeatureAttentionEntry: {
        "attribute": "duration",
        "index": 3,
        "merit": 0.41,
        "spread_share": None,
        "bins": [
            {
                "label": "Over 4 min",
                "kind": "numeric",
                "lo": 240.0,
                "hi": 600.0,
                "value": None,
                "count": 42,
                "rates": {"no": 0.72, "yes": 0.28},
                "target_mean": None,
                "target_iqr": None,
            }
        ],
    },
    c.FeatureAttention: {
        "task_type": "regression",
        "class_labels": None,
        "focus_class": None,
        "base_rates": None,
        "target_mean": 1480.0,
        "features": [
            {
                "attribute": "floor_area",
                "index": 0,
                "merit": None,
                "spread_share": 0.38,
                "bins": [
                    {
                        "label": "Over 80 m2",
                        "kind": "numeric",
                        "lo": 80.0,
                        "hi": 120.0,
                        "value": None,
                        "count": 30,
                        "rates": None,
                        "target_mean": 2000.0,
                        "target_iqr": [1700.0, 2400.0],
                    }
                ],
            }
        ],
    },
    c.PredictionSignal: {
        "column": "duration",
        "value": "258",
        "bin_label": "Over 4 min",
        "direction": "against",
        "rate": 0.28,
        "base_rate": 0.12,
        "merit": 0.41,
    },
    c.FlipHint: {
        "column": "poutcome",
        "from_value": "unknown",
        "to_value": "success",
        "flips_to": "yes",
        "confidence": 0.64,
    },
}


@pytest.mark.parametrize("model, data", list(SAMPLES.items()), ids=lambda x: getattr(x, "__name__", ""))
def test_roundtrip(model, data) -> None:
    instance = model.model_validate(data)
    dumped = instance.model_dump_json()
    restored = model.model_validate_json(dumped)
    assert restored == instance


def test_all_exported_models_have_a_sample() -> None:
    """Guard: every BaseModel exported from glamli_contracts is round-trip tested,
    so a newly added contract cannot silently skip coverage."""
    import pydantic

    exported_models = {
        getattr(c, name)
        for name in c.__all__
        if isinstance(getattr(c, name), type)
        and issubclass(getattr(c, name), pydantic.BaseModel)
    }
    assert exported_models == set(SAMPLES.keys())


# Contracts produced by an LLM under OpenAI strict structured-output. A bare ``dict``
# field on any of these serializes to an open ``{"type":"object"}`` schema that OpenAI
# rejects at request time (BadRequestError 400) — so guard the shape here, in CI, not at
# runtime. Add a model to this list whenever it becomes a ``structured_model(...)`` target.
_LLM_PRODUCED_MODELS = [c.ModelCard, c.ExperimentPlan, c.UserExplanation, c.RecoveryDecision]


def _open_object_schemas(node: object, path: str = "root") -> list[str]:
    """Paths of every object schema that permits arbitrary keys (a strict-mode offender:
    ``{"type": "object", "additionalProperties": true}``, i.e. a bare ``dict`` field)."""
    offenders: list[str] = []
    if isinstance(node, dict):
        if node.get("type") == "object" and node.get("additionalProperties") is True:
            offenders.append(path)
        for key, value in node.items():
            offenders += _open_object_schemas(value, f"{path}.{key}")
    elif isinstance(node, list):
        for i, value in enumerate(node):
            offenders += _open_object_schemas(value, f"{path}[{i}]")
    return offenders


@pytest.mark.parametrize("model", _LLM_PRODUCED_MODELS, ids=lambda m: m.__name__)
def test_llm_produced_contracts_have_no_open_object_fields(model) -> None:
    """A bare ``dict`` on an LLM-produced contract fails OpenAI strict schema at request
    time; catch it as a schema shape violation instead."""
    offenders = _open_object_schemas(model.model_json_schema())
    assert not offenders, (
        f"{model.__name__} has open object schema(s) OpenAI strict mode rejects: "
        f"{offenders}. Replace any bare `dict` field with a typed BaseModel."
    )


# The §05 attention models are persisted and served in camelCase (alias dump) so the
# stored JSONB blob matches the wire shape the frontend reads. These tests pin that
# dump shape and prove class-label dict keys — user data that may contain underscores —
# pass through an alias dump verbatim (a recursive key transform would corrupt them).


def test_feature_attention_camel_dump_classification() -> None:
    instance = c.FeatureAttention.model_validate(
        {
            "task_type": "classification",
            "class_labels": ["blue_collar", "white_collar"],
            "focus_class": "white_collar",
            "base_rates": {"blue_collar": 0.88, "white_collar": 0.12},
            "target_mean": None,
            "features": [
                {
                    "attribute": "duration",
                    "index": 3,
                    "merit": 0.41,
                    "spread_share": None,
                    "bins": [
                        {
                            "label": "Over 4 min",
                            "kind": "numeric",
                            "lo": 240.0,
                            "hi": 600.0,
                            "value": None,
                            "count": 42,
                            "rates": {"blue_collar": 0.72, "white_collar": 0.28},
                            "target_mean": None,
                            "target_iqr": None,
                        }
                    ],
                }
            ],
        }
    )
    dumped = instance.model_dump(by_alias=True)
    assert set(dumped) == {
        "taskType", "classLabels", "focusClass", "baseRates", "targetMean", "features",
    }
    assert set(dumped["features"][0]) == {
        "attribute", "index", "merit", "spreadShare", "bins",
    }
    assert set(dumped["features"][0]["bins"][0]) == {
        "label", "kind", "lo", "hi", "value", "count", "rates", "targetMean", "targetIqr",
    }
    # Class-label keys survive verbatim — never camelized.
    assert set(dumped["baseRates"]) == {"blue_collar", "white_collar"}
    assert set(dumped["features"][0]["bins"][0]["rates"]) == {"blue_collar", "white_collar"}
    # And the camel dump validates back to an equal instance (populate_by_name).
    assert c.FeatureAttention.model_validate(dumped) == instance


def test_feature_attention_camel_dump_regression() -> None:
    instance = c.FeatureAttention.model_validate(SAMPLES[c.FeatureAttention])
    dumped = instance.model_dump(by_alias=True)
    assert dumped["taskType"] == "regression"
    assert dumped["targetMean"] == 1480.0
    assert dumped["features"][0]["spreadShare"] == 0.38
    bin0 = dumped["features"][0]["bins"][0]
    assert bin0["targetMean"] == 2000.0
    assert bin0["targetIqr"] == [1700.0, 2400.0]
    assert c.FeatureAttention.model_validate(dumped) == instance
