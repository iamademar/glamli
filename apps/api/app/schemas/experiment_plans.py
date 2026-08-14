"""Request/response models for the Setup stage (plan 08, master §5.4, §8 Stage 3).

Two surfaces:

* ``POST /api/experiment-plans`` — ask the Experiment Planner agent to propose a plan
  for a dataset (grounded in its confirmed domain spec), validate it, and persist a new
  version. Returns the persisted :class:`ExperimentPlanResponse`.
* ``POST /api/experiment-plans/{id}/confirm`` — mark a persisted plan confirmed, which
  flips the Run-stage workflow gate.

camelCase on the wire matches the repo convention (``schemas/domain.py``): requests read
camelCase via ``Field(alias=...)`` + ``populate_by_name=True``; responses emit camelCase
via ``Field(serialization_alias=...)``.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ExperimentPlanRequest(BaseModel):
    """Body of ``POST /api/experiment-plans`` — ask the Experiment Planner agent to
    propose a plan. The task type / target come from the latest confirmed domain spec
    (read server-side), not the client."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    business_question: str | None = Field(default=None, alias="businessQuestion")
    stage: str | None = None


class PreprocessingUpdateRequest(BaseModel):
    """Body of ``PUT /api/experiment-plans/{id}/preprocessing`` — the user's edited
    preprocessing step ids. Saving persists a new (unconfirmed) plan version."""

    model_config = ConfigDict(populate_by_name=True)

    preprocessing_steps: list[str] = Field(alias="preprocessingSteps")


class PreprocessingOption(BaseModel):
    """One selectable preprocessing step for the Setup edit modal. ``available``
    reflects whether WEKA currently reports the step's underlying filter class; the keys
    are already flat, so no camelCase aliasing is needed."""

    id: str
    label: str
    description: str
    available: bool


class EvaluationUpdateRequest(BaseModel):
    """Body of ``PUT /api/experiment-plans/{id}/evaluation`` — the user's edited
    evaluation method + parameters. Saving persists a new (unconfirmed) plan version.

    ``primary_metric``/``secondary_metrics`` are unchanged by this surface (still
    LLM-chosen, read-only in Setup) — only the method and its numeric/boolean knobs
    are user-editable here."""

    model_config = ConfigDict(populate_by_name=True)

    evaluation_method: str = Field(alias="evaluationMethod")
    cv_folds: int = Field(alias="cvFolds")
    split_seed: int = Field(alias="splitSeed")
    split_train_percent: float = Field(alias="splitTrainPercent")
    split_preserve_order: bool = Field(alias="splitPreserveOrder")


class MetricUpdateRequest(BaseModel):
    """Body of ``PUT /api/experiment-plans/{id}/metrics`` — the user's edited primary +
    secondary metrics. Saving persists a new (unconfirmed) plan version.

    The primary metric determines the winning model; the secondary metrics are reported
    for context. Both are normalised + validated against the plan's task type server-side
    (an off-task primary is rejected 422; an off-task secondary is dropped)."""

    model_config = ConfigDict(populate_by_name=True)

    primary_metric: str = Field(alias="primaryMetric")
    secondary_metrics: list[str] = Field(default_factory=list, alias="secondaryMetrics")


class MetricOption(BaseModel):
    """One selectable metric for the Setup metric editor. The approved set is a closed,
    WEKA-anchored table per task type (``app.agents.metrics``); every option is always
    computable, so there is no ``available`` flag. ``is_primary_recommended`` flags the
    metric the planner originally chose as primary, so the editor can show a
    "Recommended" pill; ``description`` is the participant-facing one-line explanation."""

    id: str
    label: str
    description: str
    is_primary_recommended: bool = Field(serialization_alias="isPrimaryRecommended")


class ModelUpdateRequest(BaseModel):
    """Body of ``PUT /api/experiment-plans/{id}/models`` — the user's edited candidate
    model ids. Saving persists a new (unconfirmed) plan version; ``baseline`` is always
    kept server-side even if omitted."""

    model_config = ConfigDict(populate_by_name=True)

    candidate_model_ids: list[str] = Field(alias="candidateModelIds")


class ModelOption(BaseModel):
    """One selectable candidate model for the Setup model editor. The approved set is a
    closed, startup-validated registry per task type; ``available`` is False only for the
    few dataset-conditional models (``model_registry.MODEL_CONSTRAINTS``) the plan's
    dataset cannot run, with ``unavailable_reason`` carrying the participant-facing
    explanation the editor shows on the greyed-out option. ``is_baseline`` flags the
    model the plan must always include, so the modal can lock its checkbox. ``family``
    is the structural WEKA-package family (tree/linear/bayes/rules/ensemble/lazy), used
    by the custom model browser's filter chips."""

    id: str
    label: str
    description: str
    available: bool
    unavailable_reason: str | None = Field(
        None, serialization_alias="unavailableReason"
    )
    is_baseline: bool = Field(serialization_alias="isBaseline")
    family: str


class ExperimentPlanResponse(BaseModel):
    """The persisted experiment plan projected to the wire. ``id`` lets the frontend
    call the confirm endpoint; ``confirmed`` drives the continue/Run gate."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    dataset_id: str = Field(serialization_alias="datasetId")
    version: int
    task_type: str | None = Field(serialization_alias="taskType")
    target_column: str | None = Field(serialization_alias="targetColumn")
    excluded_columns: list[str] = Field(serialization_alias="excludedColumns")
    preprocessing_steps: list[str] = Field(serialization_alias="preprocessingSteps")
    preprocessing_rationale: dict[str, str] = Field(
        default_factory=dict, serialization_alias="preprocessingRationale"
    )
    # Frozen snapshot of the planner's ORIGINAL recommendation — the Setup "Recommended"
    # pill and "why" pin to these so they don't drift when the user edits the plan.
    recommended_preprocessing_steps: list[str] = Field(
        default_factory=list, serialization_alias="recommendedPreprocessingSteps"
    )
    recommended_preprocessing_rationale: dict[str, str] = Field(
        default_factory=dict, serialization_alias="recommendedPreprocessingRationale"
    )
    candidate_model_ids: list[str] = Field(serialization_alias="candidateModelIds")
    # Frozen snapshot of the planner's ORIGINAL candidate models — the Setup step-4
    # "Recommended" pill pins to these so it doesn't drift when the user edits the models.
    recommended_model_ids: list[str] = Field(
        default_factory=list, serialization_alias="recommendedModelIds"
    )
    # Frozen snapshot of the planner's ORIGINAL three named model presets — the Setup
    # model editor's preset cards read these. Empty for plans saved before presets
    # existed; the editor degrades to a custom-only view in that case.
    preset_model_ids: dict[str, list[str]] = Field(
        default_factory=dict, serialization_alias="presetModelIds"
    )
    preset_descriptions: dict[str, str] = Field(
        default_factory=dict, serialization_alias="presetDescriptions"
    )
    # The preset name whose model set exactly matches candidate_model_ids (order
    # independent), or None if the user has edited into a custom selection.
    active_preset: str | None = Field(default=None, serialization_alias="activePreset")
    evaluation_method: str | None = Field(serialization_alias="evaluationMethod")
    cv_folds: int = Field(serialization_alias="cvFolds")
    split_seed: int = Field(serialization_alias="splitSeed")
    split_train_percent: float = Field(serialization_alias="splitTrainPercent")
    split_preserve_order: bool = Field(serialization_alias="splitPreserveOrder")
    # Frozen original evaluation method (the step-5 "Recommended" pill pins to this).
    recommended_evaluation_method: str | None = Field(
        default=None, serialization_alias="recommendedEvaluationMethod"
    )
    primary_metric: str | None = Field(serialization_alias="primaryMetric")
    # Frozen original primary metric (the step-4 metric "Recommended" pill pins to this).
    recommended_primary_metric: str | None = Field(
        default=None, serialization_alias="recommendedPrimaryMetric"
    )
    secondary_metrics: list[str] = Field(serialization_alias="secondaryMetrics")
    rationale: str | None
    limitations: list[str]
    requires_user_confirmation: bool = Field(
        serialization_alias="requiresUserConfirmation"
    )
    confirmed: bool
