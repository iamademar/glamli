"""Request/response models for the Run stage (plan 09, master §8 Stage 4, §13).

Surfaces:

* ``POST /api/model-runs`` — create a queued run for a confirmed experiment plan
  (idempotent on ``idempotencyKey``).
* ``GET  /api/model-runs/{id}`` — the run's current named state + the ModelReport once
  it completes (the refresh-survival read path).
* ``GET  /api/model-runs/{id}/events`` — SSE stream of named-state transitions.
* ``POST /api/model-runs/{id}/cancel`` — request cancellation.

camelCase on the wire matches the repo convention (``schemas/experiment_plans.py``).
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ModelRunRequest(BaseModel):
    """Body of ``POST /api/model-runs``. The plan must be confirmed; the dataset is
    resolved from the plan server-side when omitted."""

    model_config = ConfigDict(populate_by_name=True)

    experiment_plan_id: str = Field(alias="experimentPlanId")
    study_session_id: str = Field(alias="studySessionId")
    dataset_id: str | None = Field(default=None, alias="datasetId")
    idempotency_key: str | None = Field(default=None, alias="idempotencyKey")


class CandidateResultResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    model_id: str = Field(serialization_alias="modelId")
    model_label: str = Field(serialization_alias="modelLabel")
    primary_metric_value: float | None = Field(serialization_alias="primaryMetricValue")
    secondary_metrics: dict[str, float] = Field(serialization_alias="secondaryMetrics")
    # Per-fold CV spread (review item 2). None for split runs / old rows.
    cv_variation: dict | None = Field(default=None, serialization_alias="cvVariation")
    rank: int | None
    is_selected: bool = Field(serialization_alias="isSelected")
    is_baseline: bool = Field(serialization_alias="isBaseline")
    failed: bool
    # Why this candidate was unusable, when ``failed`` (e.g. "training failed: …"). Lets
    # the Run page explain a NO_MODEL failure per-model. None on successful candidates.
    error: str | None = None


class ModelReportResponse(BaseModel):
    """The verified ModelReport projected to the wire (master §5.6)."""

    model_config = ConfigDict(populate_by_name=True)

    selected_model_id: str = Field(serialization_alias="selectedModelId")
    selected_model_label: str = Field(serialization_alias="selectedModelLabel")
    primary_metric_name: str = Field(serialization_alias="primaryMetricName")
    primary_metric_value: float = Field(serialization_alias="primaryMetricValue")
    baseline_metric_value: float = Field(serialization_alias="baselineMetricValue")
    confusion_matrix: list[list[int]] | None = Field(serialization_alias="confusionMatrix")
    class_distribution: dict[str, int] | None = Field(serialization_alias="classDistribution")
    residual_summary: dict | None = Field(serialization_alias="residualSummary")
    # Run-level review diagnostics (items 5 & 6). All optional / None on old runs.
    feature_ranking: list[dict] | None = Field(
        default=None, serialization_alias="featureRanking"
    )
    learning_curve: list[dict] | None = Field(
        default=None, serialization_alias="learningCurve"
    )
    # "What the model paid attention to" evidence (§05 redesign) — a nested
    # FeatureAttention object; passed through verbatim so the field stays in lockstep
    # with the contract without a second schema to maintain. None on old runs.
    feature_attention: dict | None = Field(
        default=None, serialization_alias="featureAttention"
    )
    diagnostics: dict | None = None
    limitations: list[str]
    warnings: list[str]


class AttentionRowsResponse(BaseModel):
    """A sample of real dataset rows matching one §05 feature-bin predicate.

    ``rows`` are ``{column: value}`` maps (nominal values as strings, numerics rounded);
    ``classAttribute`` names the outcome/target column so the frontend can chip it.
    ``matched`` is the true count in the bin; ``sampled`` is how many were returned."""

    model_config = ConfigDict(populate_by_name=True)

    attribute: str
    class_attribute: str = Field(serialization_alias="classAttribute")
    matched: int
    sampled: int
    rows: list[dict]


class ModelCardAnswerResponse(BaseModel):
    """One answered checklist question on a Model Card (mirrors glamli_contracts.ModelCardAnswer)."""

    model_config = ConfigDict(populate_by_name=True)

    answer: str
    grounded_in: list[str] = Field(serialization_alias="groundedIn")
    computed: bool


class ModelCardVerdictResponse(BaseModel):
    """The Model Card's holistic verdict (mirrors glamli_contracts.ModelCardVerdict)."""

    model_config = ConfigDict(populate_by_name=True)

    status: str
    headline: str
    explanation: str


class MinorityRecallStatResponse(BaseModel):
    """Per-class recall for a binary classification candidate's minority class
    (mirrors glamli_contracts.MinorityRecallStat)."""

    model_config = ConfigDict(populate_by_name=True)

    class_label: str = Field(serialization_alias="classLabel")
    recall: float
    actual: int
    found: int
    missed: int


class ReviewSectionResponse(BaseModel):
    """One bucket of the 6-item minimum review (mirrors glamli_contracts.ReviewSection)."""

    model_config = ConfigDict(populate_by_name=True)

    key: str
    title: str
    answer_keys: list[str] = Field(serialization_alias="answerKeys")


class ModelCardResponse(BaseModel):
    """A holistic verdict, an optional minority-class recall stat, and 8 of the
    10 classic ML model-card checklist questions for one candidate.

    "Stability" and "Fairness/cohorts" are out of scope (master feature decision —
    no per-fold data and no cohort infrastructure exist).
    """

    model_config = ConfigDict(populate_by_name=True)

    verdict: ModelCardVerdictResponse
    minority_class_recall: MinorityRecallStatResponse | None = Field(
        default=None, serialization_alias="minorityClassRecall"
    )
    confusion_matrix: list[list[int]] | None = Field(
        default=None, serialization_alias="confusionMatrix"
    )
    class_labels: list[str] | None = Field(default=None, serialization_alias="classLabels")
    baseline: ModelCardAnswerResponse
    generalization: ModelCardAnswerResponse
    metric_fit: ModelCardAnswerResponse = Field(serialization_alias="metricFit")
    errors: ModelCardAnswerResponse
    leakage: ModelCardAnswerResponse
    features: ModelCardAnswerResponse
    usefulness: ModelCardAnswerResponse
    documentation: ModelCardAnswerResponse
    # Review-checklist additions (item 2 CV variation, item 5 overfitting) + the 6-bucket
    # grouping. Optional / None on old cached cards, where the UI falls back to the grid.
    cv_variation: ModelCardAnswerResponse | None = Field(
        default=None, serialization_alias="cvVariation"
    )
    overfitting: ModelCardAnswerResponse | None = None
    feature_ranking: list[dict] | None = Field(
        default=None, serialization_alias="featureRanking"
    )
    residual_points: list[dict] | None = Field(
        default=None, serialization_alias="residualPoints"
    )
    review_sections: list[ReviewSectionResponse] | None = Field(
        default=None, serialization_alias="reviewSections"
    )


class ModelRunResponse(BaseModel):
    """A run's current state. ``report``/``candidates`` are populated once completed."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    experiment_plan_id: str = Field(serialization_alias="experimentPlanId")
    dataset_id: str = Field(serialization_alias="datasetId")
    study_session_id: str = Field(serialization_alias="studySessionId")
    status: str
    stage: str | None
    error_code: str | None = Field(serialization_alias="errorCode")
    error_message: str | None = Field(serialization_alias="errorMessage")
    report: ModelReportResponse | None = None
    candidates: list[CandidateResultResponse] = []
