"""Request/response models for the Domain stage (plan 07, master §5.2, §8 Stage 2).

Two surfaces share this module:

* The **user-confirmed domain specification** persisted by
  ``PUT /api/datasets/{id}/domain-specification`` — versioned, so edits can be
  reconstructed (master §12). The user is the decision-maker; the agent only proposes.
* The **agent proposal** returned by ``POST /api/problem-specifications`` — the Task
  Framing agent's :class:`glamli_contracts.ProblemSpecification` projected to the wire.

camelCase on the wire matches the repo convention (``schemas/datasets.py`` /
``schemas/agents.py``): requests read camelCase via ``Field(alias=...)`` +
``populate_by_name=True``; responses emit camelCase via ``Field(serialization_alias=...)``.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# A column's role in the user-confirmed spec. ``feature`` is an ordinary input
# column; ``identifier``/``excluded`` are kept out of training; ``target`` is the
# column to predict (mirrored by ``target_column`` for the queryable gate).
ColumnRole = str  # feature | identifier | target | excluded


class ColumnSpecIn(BaseModel):
    """One user-confirmed column entry (description + role + optional type override).

    The four option fields refine *how* a ``type_override`` is performed and are all
    optional: absent means "keep the historical default", so every spec persisted before
    they existed stays valid and keeps producing the same WEKA filters. See
    :mod:`app.services.type_override` for how each maps to a WEKA flag —
    ``bin_auto`` is deliberately separate from ``bins`` because WEKA's ``-O`` ignores
    ``-B`` and reframes the count as a ceiling rather than an exact value.
    """

    model_config = ConfigDict(populate_by_name=True)

    name: str
    description: str | None = None
    role: ColumnRole = "feature"
    type_override: str | None = Field(default=None, alias="typeOverride")
    #: WEKA ``-B`` — bin count for a ``nominal_binned`` cast.
    bins: int | None = None
    #: How bin cut points are chosen: ``width`` | ``freq`` | ``supervised``.
    bin_strategy: str | None = Field(default=None, alias="binStrategy")
    #: WEKA ``-O`` — let WEKA optimise the bin count (equal-width only).
    bin_auto: bool | None = Field(default=None, alias="binAuto")
    #: WEKA ``-N`` — minimum rows a nominal value needs to escape the merged category.
    merge_min: int | None = Field(default=None, alias="mergeMin")


class LeakageReasonIO(BaseModel):
    """One possibly-leaking column and why, split by provenance the same way
    :class:`ColumnNarrativeView` is (request AND response shape — one class serves
    both directions). ``grounded`` (with its ``groundedSource``) is what the user's
    notes or the column's own values support and is null when nothing is grounded;
    ``theorized`` is the model's own inference about why it could leak, always present."""

    model_config = ConfigDict(populate_by_name=True)

    column: str
    grounded: str | None = None
    grounded_source: Literal["dictionary", "values"] | None = Field(
        default=None, alias="groundedSource", serialization_alias="groundedSource"
    )
    theorized: str


class ExclusionReasonIO(BaseModel):
    """One excluded column and why (request AND response shape — one class serves both
    directions). A single ``reason``: unlike leakage there is no grounded/theorized split,
    because an exclusion is one judgement rather than a fact plus an inference."""

    model_config = ConfigDict(populate_by_name=True)

    column: str
    reason: str


def normalize_leakage_reason(item: dict) -> dict:
    """Coerce a stored leakage-reason dict into the current grounded/theorized shape.

    Rows persisted before the provenance split store the flat ``{column, reason}``
    shape with no ``theorized``. Surfacing such a row through the response schema
    would fail validation (``theorized`` is required), so map the legacy single
    string into the ``theorized`` half — the honest reading, since it was never
    separated into fact vs. inference. Already-split rows pass through unchanged.
    """
    if "theorized" in item:
        return item
    return {
        "column": item.get("column"),
        "grounded": None,
        "grounded_source": None,
        "theorized": item.get("reason") or "",
    }


class DomainSpecificationRequest(BaseModel):
    """Body of ``PUT /api/datasets/{id}/domain-specification`` — the user-confirmed
    spec. Every field is optional so the frontend can persist incrementally as the
    user fills the stage in; each save writes a new version."""

    model_config = ConfigDict(populate_by_name=True)

    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    business_goal: str | None = Field(default=None, alias="businessGoal")
    task_type: str | None = Field(default=None, alias="taskType")
    target_column: str | None = Field(default=None, alias="targetColumn")
    excluded_columns: list[str] = Field(default_factory=list, alias="excludedColumns")
    excluded_reasons: list[ExclusionReasonIO] = Field(
        default_factory=list, alias="excludedReasons"
    )
    possible_leakage_columns: list[str] = Field(
        default_factory=list, alias="possibleLeakageColumns"
    )
    possible_leakage_reasons: list[LeakageReasonIO] = Field(
        default_factory=list, alias="possibleLeakageReasons"
    )
    assumptions: list[str] = Field(default_factory=list)
    columns: list[ColumnSpecIn] = Field(default_factory=list)
    success_priority: str | None = Field(default=None, alias="successPriority")
    costly_false_positive: bool | None = Field(default=None, alias="costlyFalsePositive")
    costly_false_negative: bool | None = Field(default=None, alias="costlyFalseNegative")


class ColumnSpecOut(BaseModel):
    """A persisted column entry, projected to camelCase for the response."""

    model_config = ConfigDict(populate_by_name=True)

    name: str
    description: str | None = None
    role: ColumnRole = "feature"
    type_override: str | None = Field(default=None, serialization_alias="typeOverride")
    # Mirrors ColumnSpecIn so a reloaded spec restores the user's binning choices.
    bins: int | None = None
    bin_strategy: str | None = Field(default=None, serialization_alias="binStrategy")
    bin_auto: bool | None = Field(default=None, serialization_alias="binAuto")
    merge_min: int | None = Field(default=None, serialization_alias="mergeMin")


class DomainSpecificationResponse(BaseModel):
    """The latest persisted snapshot returned by the PUT (the version just written)."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(serialization_alias="datasetId")
    version: int
    task_type: str | None = Field(serialization_alias="taskType")
    target_column: str | None = Field(serialization_alias="targetColumn")
    excluded_columns: list[str] = Field(serialization_alias="excludedColumns")
    excluded_reasons: list[ExclusionReasonIO] = Field(
        default_factory=list, serialization_alias="excludedReasons"
    )
    possible_leakage_columns: list[str] = Field(
        serialization_alias="possibleLeakageColumns"
    )
    possible_leakage_reasons: list[LeakageReasonIO] = Field(
        serialization_alias="possibleLeakageReasons"
    )
    assumptions: list[str]
    business_goal: str | None = Field(serialization_alias="businessGoal")
    columns: list[ColumnSpecOut]
    success_priority: str | None = Field(serialization_alias="successPriority")
    costly_false_positive: bool | None = Field(
        serialization_alias="costlyFalsePositive"
    )
    costly_false_negative: bool | None = Field(
        serialization_alias="costlyFalseNegative"
    )


class ProblemSpecificationRequest(BaseModel):
    """Body of ``POST /api/problem-specifications`` — ask the Task Framing agent to
    propose a spec for a dataset, optionally grounded in the user's business question."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    business_question: str | None = Field(default=None, alias="businessQuestion")
    stage: str | None = None


class ProblemSpecificationResponse(BaseModel):
    """The agent's :class:`glamli_contracts.ProblemSpecification` projected to the wire.
    The final target and task type remain user-confirmed decisions (this is a proposal,
    not a commitment)."""

    model_config = ConfigDict(populate_by_name=True)

    business_goal: str = Field(serialization_alias="businessGoal")
    task_type: str = Field(serialization_alias="taskType")
    target_column: str | None = Field(serialization_alias="targetColumn")
    prediction_unit: str = Field(serialization_alias="predictionUnit")
    positive_class: str | None = Field(serialization_alias="positiveClass")
    success_priority: str = Field(serialization_alias="successPriority")
    possible_leakage_columns: list[str] = Field(
        serialization_alias="possibleLeakageColumns"
    )
    possible_leakage_reasons: list[LeakageReasonIO] = Field(
        serialization_alias="possibleLeakageReasons"
    )
    assumptions: list[str]
    clarification_required: bool = Field(serialization_alias="clarificationRequired")
    clarification_question: str | None = Field(
        serialization_alias="clarificationQuestion"
    )


class ColumnDescriptionsRequest(BaseModel):
    """Body of ``POST /api/column-descriptions`` — ask GLAMLI to draft a plain-language
    note for each real column, used to pre-fill the Domain stage's column cards."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class ColumnDescriptionsResponse(BaseModel):
    """Drafted notes keyed by real column name (one note each). Hallucinated columns are
    filtered out by the service before this is returned.

    Also carries the Domain welcome on the one call that seeds it (``welcomeCreated``
    True, ``welcomeText`` set) so the client injects that greeting bubble immediately on
    Domain entry — without re-fetching the transcript. On every later call both are
    empty/False (the welcome already lives in the loaded history)."""

    model_config = ConfigDict(populate_by_name=True)

    descriptions: dict[str, str]
    welcome_text: str | None = Field(default=None, serialization_alias="welcomeText")
    welcome_created: bool = Field(default=False, serialization_alias="welcomeCreated")


class DomainWelcomeRequest(BaseModel):
    """Body of ``POST /api/domain-welcome`` — seed the Stage 2 welcome chat message
    for a dataset's session WITHOUT running the column-descriptions agent.

    Needed because /domain can now enter on a draft-cache hit (the draft may have been
    written by /explore), where the descriptions LLM never runs and so can't seed the
    greeting as it normally does."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")


class DomainWelcomeResponse(BaseModel):
    """The Domain welcome text, plus whether THIS call created the row (so the client
    injects the bubble exactly once; on a later call it already lives in history)."""

    model_config = ConfigDict(populate_by_name=True)

    welcome_text: str | None = Field(default=None, serialization_alias="welcomeText")
    welcome_created: bool = Field(default=False, serialization_alias="welcomeCreated")


class FeatureExplanationsRequest(BaseModel):
    """Body of ``POST /api/feature-explanations`` — ask GLAMLI to draft a plain-language
    ML-treatment explanation for each real column, used to fill the Setup feature modal."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class FeatureExplanationOut(BaseModel):
    """One column's ML-treatment explanation, projected to camelCase for the response."""

    model_config = ConfigDict(populate_by_name=True)

    treatment_label: str = Field(serialization_alias="treatmentLabel")
    explanation: str
    example: str | None = None


class FeatureExplanationsResponse(BaseModel):
    """Drafted explanations keyed by real column name (one each). Hallucinated columns are
    filtered out by the service before this is returned."""

    model_config = ConfigDict(populate_by_name=True)

    explanations: dict[str, FeatureExplanationOut]


class ColumnGroupsRequest(BaseModel):
    """Body of ``POST /api/column-groups`` — ask GLAMLI to cluster a dataset's input
    columns into a few named sections for the Predict form. ``targetColumn`` and
    ``excludedColumns`` (identifiers / join keys) are left out of the grouping so only
    real input fields are placed."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    target_column: str | None = Field(default=None, alias="targetColumn")
    excluded_columns: list[str] = Field(default_factory=list, alias="excludedColumns")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class ColumnGroupOut(BaseModel):
    """One named section of input columns, in display order."""

    model_config = ConfigDict(populate_by_name=True)

    name: str
    columns: list[str]


class ColumnGroupsResponse(BaseModel):
    """The Predict form's input columns clustered into named sections, in display order.

    Every input column appears in exactly one group; hallucinated names are filtered and
    any column the agent omitted is swept into a trailing "Other" group by the service."""

    model_config = ConfigDict(populate_by_name=True)

    groups: list[ColumnGroupOut]
