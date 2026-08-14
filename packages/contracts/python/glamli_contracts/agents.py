"""GLAMLI agent output contracts (master plan §5).

These are the validated objects each role-specialised agent writes into shared
workflow state. Every agent hand-off is validated against one of these models
before it is persisted or shown (master §6). They are the single source of truth:
``apps/api`` imports them for validation and persistence, and they are projected
to TypeScript for the frontend via the OpenAPI-generated ``api.d.ts``.

Field definitions are transcribed verbatim from master §5.2–§5.9. Do not change a
field here without updating the master plan and bumping
``contracts_schema_version`` in __about__.py.

Any new model exported from this package (added to ``__all__`` in __init__.py) must
also get a ``SAMPLES`` entry in ``tests/test_roundtrip.py`` — the
``test_all_exported_models_have_a_sample`` guard fails otherwise.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class LeakageReason(BaseModel):
    """One possibly-leaking column and why it could leak the target (master §5.2
    extension), split by provenance the same way ``ColumnNarrative`` is so the user
    can tell an observable fact from the model's inference before acting on it.

    ``column`` must also appear in ``possible_leakage_columns``. ``grounded`` holds
    only what the column's own name/type/values or the user's attached notes
    directly support (e.g. "``account_closed_date`` is a date column") — null when
    nothing about the column is genuinely grounded (never padded with inference).
    ``grounded_source`` says where that grounded text came from (``"dictionary"``
    for the user's attached notes, ``"values"`` for the column's own schema/values)
    and is null exactly when ``grounded`` is. ``theorized`` is the model's own
    one-sentence inference about *why* the column could leak the target (e.g. "it is
    likely populated only after churn is known") — always present.

    Like ``preprocessing_rationale``/``PreprocessingReason``, this is a flat list
    rather than a dict keyed by column: an open-ended map is not representable in
    the LLM's strict structured-output schema (it becomes ``additionalProperties``
    with no fixed ``properties``, which the provider rejects)."""

    column: str
    grounded: str | None = None
    grounded_source: Literal["dictionary", "values"] | None = None
    theorized: str


class ProblemSpecification(BaseModel):
    """Task Framing Agent output (master §5.2).

    The backend must validate the returned target and columns against the actual
    dataset schema before accepting this."""

    business_goal: str
    task_type: Literal["classification", "regression"]
    target_column: str | None
    prediction_unit: str
    positive_class: str | None
    success_priority: Literal[
        "balanced",
        "catch_more_positive_cases",
        "avoid_false_alarms",
        "minimise_numeric_error",
    ]
    possible_leakage_columns: list[str]
    possible_leakage_reasons: list[LeakageReason]
    assumptions: list[str]
    clarification_required: bool
    clarification_question: str | None


class EdaChecklistFacts(BaseModel):
    """EDA Checklist agent output (master §5.3) — the LLM's interpretive slots ONLY.

    Deterministic counts (records / fields / missing values) are computed by the
    backend from the stored WEKA profile and never pass through the model, so the
    LLM cannot contradict them. ``likely_target`` must be a real column (the
    service validates it against the schema, falling back to the detected class
    attribute). ``special_values`` are sentinel values a novice would misread
    (e.g. a numeric column using ``-1`` for "not applicable");
    ``fields_needing_interpretation`` are columns whose meaning needs the user's
    domain knowledge."""

    row_meaning: str
    likely_target: str | None
    special_values: list[str]
    fields_needing_interpretation: list[str]


class EdaChecklistItem(BaseModel):
    """One of the four EDA questions on the checklist card (master §5.3).

    ``question`` is fixed product copy composed by the backend; ``facts`` are the
    short lines under it (deterministic counts + validated LLM insights).
    ``attention`` marks the item as needing the user's eye (rendered "!"),
    ``link`` names the Explore surface the item's button navigates to."""

    key: Literal["contents", "trust", "fields", "relationships"]
    question: str
    facts: list[str]
    attention: bool = False
    link: Literal["overview", "preview", "visualization", "technical"]


class EdaChecklist(BaseModel):
    """The composed EDA checklist card shown the moment a dataset is uploaded
    (master §5.3).

    Replaces the Dataset Orientation narration: instead of prose, the assistant
    presents the four questions of exploratory data analysis with grounded facts
    and a link into the matching Explore surface. This whole object is persisted
    as the ``content`` JSON of a ``kind="eda_checklist"`` chat message; ``version``
    lets the frontend parse older payloads safely."""

    version: int = 1
    dataset_id: str
    file_name: str
    intro: str
    items: list[EdaChecklistItem]


class ExploreQuestion(BaseModel):
    """One suggested follow-up question for the Explore view (master §5.3).

    ``scope`` says whether the question hangs off a dataset column or a
    data-quality tile. ``key`` is the column name (for ``scope="column"``) or the
    tile kind (``rows`` | ``columns`` | ``missing`` | ``outliers`` | ``duplicates``).
    The service validates column keys against the real schema before showing them."""

    scope: Literal["column", "tile"]
    key: str
    question: str


class ExploreFollowUps(BaseModel):
    """Explore follow-up questions agent output (master §5.3).

    A flat list of short, dataset-grounded questions the user can click to ask the
    assistant. Questions only — the answer is produced live by the chat agent when a
    question is sent. A flat list (rather than nested dicts keyed by column/tile) keeps
    the structured-output schema robust; the backend groups it by scope before
    returning it."""

    questions: list[ExploreQuestion]


class TypeQuestions(BaseModel):
    """Type-tab follow-up questions agent output (Domain column modal).

    The clickable questions shown under the Type tab of the Domain column modal,
    generated for ONE column at ONE effective WEKA type — the questions describe what
    that specific cast puts on screen (the binning strategy and group table, the
    rare-value merge, or the plain numeric stats), so they are regenerated when the
    user picks a different type and cached per (column, type).

    A flat list of plain strings: unlike ``ExploreFollowUps`` there is nothing to group
    by, because the request already scopes the call to a single column."""

    questions: list[str]


class ColumnDescription(BaseModel):
    """One plain-language note for a dataset column (master §8 Stage 2).

    ``column`` must be a real column name in the dataset (the service validates it
    against the schema before showing it). ``note`` is a short, novice-facing
    description of what the column appears to mean — a draft the user can edit. It
    opens by naming the column explicitly, never with a pronoun ("This column", "It"),
    because the note is shown detached from any heading."""

    column: str
    note: str


class ColumnDescriptions(BaseModel):
    """Column-descriptions agent output (master §8 Stage 2).

    A draft plain-language note per column, used to pre-fill the Domain stage's
    per-column cards so the user edits rather than writes from scratch. A flat list
    (rather than a dict) keeps the structured-output schema robust; the backend
    validates column names against the real schema and collapses to one note each."""

    descriptions: list[ColumnDescription]


class ColumnNarrative(BaseModel):
    """One tone-adjusted description of a dataset column for the Explore column
    modal (master §5.3), split by provenance so the user can tell what is backed
    by their data from what the model is merely inferring.

    ``column`` must be a real column name in the dataset (the service validates
    it against the schema before showing it). ``grounded`` holds only what the
    user's attached notes or the column's own name/type/values directly support
    — null when nothing about the column is genuinely grounded (never padded
    with inference). ``grounded_source`` says where that grounded text came from
    (``"dictionary"`` for the user's attached notes, ``"values"`` for the
    column's own schema/values) and is null exactly when ``grounded`` is.
    ``theorized`` is the model's own interpretation of what the column likely
    represents and why it matters *for this specific dataset* — always present,
    written at the tone resolved for the signed-in user (see ``app.agents.tone``).

    Both ``grounded`` and ``theorized`` open by naming the column explicitly, never
    with a pronoun ("This column", "It"): each renders in its own labelled block and
    is quoted into the assistant chat, so each must read as self-contained."""

    column: str
    grounded: str | None = None
    grounded_source: Literal["dictionary", "values"] | None = None
    theorized: str


class ColumnNarratives(BaseModel):
    """Explore column-narratives agent output (master §5.3).

    A flat list of per-column descriptions shown in the Explore column modal,
    one structured LLM call per dataset (never per click). A flat list (rather
    than a dict) keeps the structured-output schema robust; the backend
    validates column names against the real schema and collapses to one
    narrative each."""

    narratives: list[ColumnNarrative]


class ColumnGroup(BaseModel):
    """One named semantic group of dataset columns for the Predict form (master §8 Stage 5).

    ``name`` is a short, human-readable section title (e.g. "Person", "Contact",
    "Campaign History") that reads naturally as a form-section heading. ``columns``
    are the real column names that belong under it — each must be a real column in
    the dataset (the service validates them against the schema) and each input column
    belongs to exactly one group."""

    name: str
    columns: list[str]


class ColumnGroups(BaseModel):
    """Column-groups agent output (master §8 Stage 5).

    Clusters a dataset's input columns into a few named sections so the Predict form
    can present them as coherent groups instead of one flat list. A flat list of
    groups keeps the structured-output schema robust; the backend validates the column
    names against the real schema and guarantees every input column lands in exactly
    one group (any the agent omits are swept into a trailing "Other" group)."""

    groups: list[ColumnGroup]


class FeatureExplanation(BaseModel):
    """One per-column ML-treatment explanation for the Setup feature modal (master §8 Stage 3).

    ``column`` must be a real column name (the service validates it against the
    schema). ``treatment_label`` is the short ML-treatment tag (e.g. "Numeric
    feature", "One-hot encoded", "Dropped identifier", "Prediction target").
    ``explanation`` is a 2-4 sentence beginner-facing note in markdown — what the
    column is, how the model treats it, and why. It opens by naming the column
    explicitly, never with a pronoun ("This column", "It"), because the explanation is
    read detached from any heading. ``example`` is an optional concrete example string
    drawn from *this* dataset's real values (never invented)."""

    column: str
    treatment_label: str
    explanation: str
    example: str | None = None


class FeatureExplanations(BaseModel):
    """Feature-explanations agent output (master §8 Stage 3).

    A per-column ML-treatment explanation for the Setup stage's feature modal. A flat
    list (rather than a dict) keeps the structured-output schema robust; the backend
    validates column names against the real schema and collapses to one entry each."""

    explanations: list[FeatureExplanation]


#: Canonical evaluation-metric ids the Experiment Planner may choose. Anchored to the
#: metrics the WEKA API actually returns (classification: accuracy/f1/kappa; regression:
#: rmse/mae/correlation) — see ``apps/api/app/agents/metrics.py``, the single source of
#: truth the backend validator + executor + prompt read. Constraining the schema stops
#: the LLM inventing names (e.g. "F1-score"); the backend still enforces which id is
#: valid for the plan's task type. Keep this union in sync with that module.
MetricId = Literal[
    "accuracy",
    "f1",
    "kappa",
    "rmse",
    "mae",
    "correlation",
]


class PreprocessingReason(BaseModel):
    """One chosen preprocessing step and why *this* dataset needs it (master §5.4).

    ``step`` is a preprocessing step id from the approved set (it must also appear in
    the plan's ``preprocessing_steps``). ``reason`` is a one-sentence, dataset-specific
    plain-language justification (e.g. naming the columns that are text categories)."""

    step: str
    reason: str


class ModelPresetOffer(BaseModel):
    """One named, curated candidate-model set the planner offers alongside its single
    top recommendation (master §5.4 extension).

    ``name`` is one of the three fixed preset slots (mirrored server-side by
    ``model_registry.PRESET_NAMES``): ``recommended_starter`` (should match
    ``candidate_model_ids``), ``explainability_first`` (models whose decisions are
    easy to read), or ``accuracy_oriented`` (models that typically maximize the
    primary metric). ``model_ids`` are semantic ids from the approved registry for
    the plan's task type. ``description`` is a one-sentence, plain-language summary
    of what this preset optimizes for.

    Like ``preprocessing_rationale``/``PreprocessingReason``, the *set* of three
    presets is carried as a flat list rather than a dict keyed by name: an
    open-ended map is not representable in the LLM's strict structured-output
    schema (it becomes ``additionalProperties`` with no fixed ``properties``, which
    the provider rejects). The backend collapses it to a ``{name: model_ids}`` dict
    for storage."""

    name: Literal["recommended_starter", "explainability_first", "accuracy_oriented"]
    model_ids: list[str]
    description: str


class ExperimentPlan(BaseModel):
    """Experiment Planner Agent output (master §5.4).

    ``candidate_model_ids`` are semantic IDs (e.g. baseline, interpretable_tree,
    linear_model, ensemble); the backend resolves them to approved WEKA classes.
    The LLM never supplies raw WEKA class names or command-line options.

    ``preprocessing_rationale`` is a list of ``{step, reason}`` — one entry per chosen
    preprocessing step, giving a dataset-specific reason it is needed. It is a *flat
    list rather than a dict* on purpose: an open-ended map (``dict[str, str]``) is not
    representable in the LLM's strict structured-output schema (it becomes
    ``additionalProperties`` with no fixed ``properties``, which the provider rejects),
    exactly as ``ColumnDescriptions`` uses a list. The backend collapses it to a
    ``{step: reason}`` dict for storage, keeping only entries whose ``step`` is in
    ``preprocessing_steps``. May be empty.

    ``model_presets`` are exactly three named alternative candidate-model sets (see
    ``ModelPresetOffer``) offered alongside ``candidate_model_ids`` so the Setup UI
    can present a preset picker. Same flat-list-not-dict rationale as
    ``preprocessing_rationale``."""

    task_type: Literal["classification", "regression"]
    target_column: str
    excluded_columns: list[str]
    preprocessing_steps: list[str]
    preprocessing_rationale: list[PreprocessingReason]
    candidate_model_ids: list[str]
    model_presets: list[ModelPresetOffer]
    evaluation_method: Literal[
        "cross_validation",
        "percentage_split",
    ]
    primary_metric: MetricId
    secondary_metrics: list[MetricId]
    rationale: str
    limitations: list[str]
    requires_user_confirmation: bool


class CandidateResult(BaseModel):
    """One candidate model's evaluation result within a ModelReport.

    Not defined verbatim in master §5 (referenced by ModelReport §5.6); stubbed
    here to the minimum needed and refined in Plan 09 (deterministic executor)."""

    model_id: str
    model_label: str
    primary_metric_value: float
    secondary_metrics: dict[str, float] = {}
    #: Per-fold cross-validation spread (review item 2 — CV variation). The WEKA
    #: ``foldStats`` block: ``{metric, folds, scores, mean, std, min, max}``. ``None`` for
    #: percentage-split runs, old rows, or when WEKA did not return it.
    cv_variation: dict | None = None
    #: Sampled actual/predicted/residual points (review item 3 — regression error plot).
    #: Regression candidates only; ``None`` for classification and old rows.
    residual_points: list[dict] | None = None


class ModelReport(BaseModel):
    """Deterministic executor output / Results Explainer input (master §5.6)."""

    selected_model_id: str
    selected_model_label: str
    primary_metric_name: str
    primary_metric_value: float
    baseline_metric_value: float
    candidate_results: list[CandidateResult]
    confusion_matrix: list[list[int]] | None
    class_distribution: dict[str, int] | None
    residual_summary: dict | None
    #: Run-level review diagnostics (this feature's addition; all optional/None on old
    #: rows). ``feature_ranking``: InfoGain ``[{index, attribute, merit}]`` over the
    #: training columns (item 5 — learned features / leakage). ``learning_curve``:
    #: ``[{fraction, trainSize, metric}]`` for the selected model (item 5 — overfitting).
    #: ``diagnostics``: captured classification threshold/PR/calibration curves for the
    #: winner (item 6 — threshold/probability quality), keyed
    #: ``{thresholdCurve, prCurve, calibration}``.
    feature_ranking: list[dict] | None = None
    learning_curve: list[dict] | None = None
    diagnostics: dict | None = None
    #: Run-level "what the model paid attention to" evidence for the Run page §05
    #: redesign (this feature's addition). Per top-ranked column, the value ranges
    #: (bins) and — for classification — each class's rate within a bin, or — for
    #: regression — the target's mean/IQR within a bin. ``None`` on old rows or when the
    #: derivation failed (best-effort, never fails the run). See :class:`FeatureAttention`.
    feature_attention: FeatureAttention | None = None
    limitations: list[str]
    warnings: list[str]


class UserExplanation(BaseModel):
    """Results Explainer Agent output (master §5.6)."""

    summary: str
    what_went_well: list[str]
    limitations: list[str]
    appropriate_use: str
    inappropriate_use: str
    suggested_next_action: str | None


class ModelCardAnswer(BaseModel):
    """One answered checklist question on a Model Card (this feature's addition).

    ``answer`` is the plain-language verdict (ONE sentence). ``grounded_in`` lists the
    short evidence fragments the answer cites (e.g. "primary metric: f1 = 0.83",
    "baseline f1 = 0.62") so the UI can show a "grounded in" footnote — mirrors the
    Results Explainer's evidence-vs-interpretation split (master §5.6) at question
    granularity. ``computed`` is True for the four questions this feature answers
    deterministically in Python (baseline, metric_fit, generalization, errors) and False
    for the four the LLM narrates (leakage, features, usefulness, documentation) — the
    UI can use it to render a small "auto-computed" vs "AI-narrated" tag if useful."""

    answer: str
    grounded_in: list[str]
    computed: bool


VerdictStatus = Literal[
    "recommended",
    "use_with_caution",
    "needs_review",
    "not_recommended",
    "baseline_only",
]


class ModelCardVerdict(BaseModel):
    """The Model Card's holistic verdict (this feature's redesign addition).

    ``status`` is a closed 5-label vocabulary the UI keys a status chip's colour
    off of. ``baseline_only`` is enforced in Python for every ``is_baseline``
    candidate (never left to the LLM's judgement — baseline-ness is a hard fact,
    not an interpretation); for every other candidate the LLM picks from the
    remaining 4 labels based on the facts block (did it beat baseline? by how
    much? is minority-class recall weak?). ``headline`` is a short, bold,
    ~8-15 word verdict sentence. ``explanation`` is 2-3 plain-language sentences on
    when to use vs avoid this model. Both ``headline`` and ``explanation`` are
    LLM-narrated for every candidate, including baselines — there is no single
    canonical baseline sentence the way there's a single canonical boolean, so
    templating this in Python would just be hardcoded UI copy in a service
    function."""

    status: VerdictStatus
    headline: str
    explanation: str


class MinorityRecallStat(BaseModel):
    """Per-class recall for the minority class of a binary classification
    candidate, derived deterministically from the already-persisted confusion
    matrix (this feature's redesign addition; never computed by an LLM).

    Only meaningful for classification with exactly two classes — ``None`` on the
    parent ``ModelCard`` for regression or >2-class candidates. ``class_label`` is
    whichever class has the smaller row-sum (fewer actual instances) in the
    confusion matrix. ``actual``/``found``/``missed`` are raw instance counts
    (``found`` = diagonal cell, ``missed`` = row-sum minus diagonal, ``actual`` =
    row-sum); ``recall`` = ``found / actual``. These same four numbers back both
    the verdict section's metric-grid stat card and the mistakes section's
    big-number mini-stats — one function produces them once."""

    class_label: str
    recall: float
    actual: int
    found: int
    missed: int


class ModelCard(BaseModel):
    """Per-candidate Model Card — a holistic verdict, an optional minority-class
    recall stat, and 8 of the 10 classic ML model-card checklist questions (this
    feature's addition; "Stability" and "Fairness/cohorts" are out of scope per
    product decision — no per-fold data and no cohort infrastructure exist).

    One card answers questions for exactly ONE ``CandidateResult`` (identified by
    ``model_run_id`` + ``candidate_id`` at the service/API layer, not carried as fields
    here — the contract is the answer payload only, mirroring how ``UserExplanation``
    does not carry its own report_id). ``verdict`` is always populated (LLM-narrated
    headline/explanation, status enforced to "baseline_only" in Python for baseline
    candidates). ``minority_class_recall``/``confusion_matrix``/``class_labels`` are
    computed deterministically in Python from the candidate's own confusion matrix
    (never LLM-authored) so the frontend's mistakes section can render identically
    for every candidate, not just the run's selected model. ``baseline``/
    ``metric_fit``/``generalization``/``errors`` are computed deterministically by
    the service from verified data and handed to the LLM as authoritative facts it
    restates, never invents (the same "state only what it contains" rule as
    ``results_explainer_service._report_facts``); ``leakage``/``features``/
    ``usefulness``/``documentation`` are LLM-narrated, still strictly grounded in
    facts given in the prompt. Every answer and the verdict's headline/explanation
    are ONE sentence (verdict explanation: 2-3 sentences)."""

    verdict: ModelCardVerdict
    minority_class_recall: MinorityRecallStat | None = None
    confusion_matrix: list[list[int]] | None = None
    class_labels: list[str] | None = None
    baseline: ModelCardAnswer
    generalization: ModelCardAnswer
    metric_fit: ModelCardAnswer
    errors: ModelCardAnswer
    leakage: ModelCardAnswer
    features: ModelCardAnswer
    usefulness: ModelCardAnswer
    documentation: ModelCardAnswer
    #: Two computed answers added for the 6-item minimum review. ``cv_variation``
    #: (item 2) states the per-fold spread; ``overfitting`` (item 5) reads the learning
    #: curve / train-vs-CV signal. Both computed deterministically in Python from the
    #: candidate's ``cv_variation`` and the report's ``learning_curve``; ``None`` when the
    #: underlying data was not captured (old run, non-CV method, WEKA hiccup), so the
    #: modal simply omits that line. Defaulted so old ModelCard payloads stay valid.
    cv_variation: ModelCardAnswer | None = None
    overfitting: ModelCardAnswer | None = None
    #: Raw evidence for the review VISUALS (not the prose answers). ``feature_ranking``
    #: is the run-level InfoGain ranking (item 5 bar chart); ``residual_points`` is this
    #: candidate's sampled actual/predicted cloud (item 3 error plot, regression only).
    #: Both deterministic passthroughs from the report/candidate, so the modal is
    #: self-contained (it only fetches the card). ``None`` when not applicable. These use
    #: closed item models (not ``list[dict]``): ``ModelCard`` is produced via OpenAI
    #: strict structured-output, which rejects any object schema without
    #: ``additionalProperties: false`` — a bare ``dict`` fails at request time.
    feature_ranking: list[FeatureRankEntry] | None = None
    residual_points: list[ResidualPoint] | None = None
    #: The 6 minimum-review buckets, each a title + the answer keys that belong to it,
    #: so the frontend renders six labelled sections instead of a flat eight-question
    #: grid. Built deterministically by the service (never LLM-authored); ``None`` only
    #: on old payloads, where the frontend falls back to the flat grid.
    review_sections: list[ReviewSection] | None = None


class ReviewSection(BaseModel):
    """One bucket of the 6-item minimum post-training review (this feature's addition).

    ``key`` is a stable slug (``baseline_vs_simple``/``unseen_data``/``mistakes``/
    ``by_class``/``learned_and_robustness``/``usefulness``); ``title`` is the display
    label; ``answer_keys`` names the ``ModelCard`` answer fields that render under it, in
    order. Deterministic UI grouping only — carries no metric values of its own."""

    key: str
    title: str
    answer_keys: list[str]


class FeatureRankEntry(BaseModel):
    """One InfoGain-ranked training column (review item 5 — learned features / leakage).

    Mirrors WEKA ``AttributeSelectionService`` ranking rows verbatim: ``index`` is the
    0-based attribute index, ``attribute`` its name, ``merit`` its InfoGain score
    (higher = more informative). A closed model (not ``list[dict]``) because it rides on
    ``ModelCard``, which is produced under OpenAI strict structured-output."""

    index: int
    attribute: str
    merit: float


class ResidualPoint(BaseModel):
    """One sampled residual (review item 3 — regression error plot).

    Mirrors WEKA ``DiagnosticsService.residuals`` point rows verbatim: ``residual`` =
    ``actual - predicted``. Closed model for the same strict-schema reason as
    :class:`FeatureRankEntry`."""

    index: int
    actual: float
    predicted: float
    residual: float


class AttentionBin(BaseModel):
    """One value range of a feature in the Run page §05 "attention" view.

    A bin is either ``numeric`` (a ``[lo, hi)`` slice of a numeric column) or
    ``nominal`` (a single ``value`` of a categorical column) — the same distinction
    WEKA ``weka_histogram`` draws. ``count`` is the number of rows in the bin.
    Classification fills ``rates`` (each class's share *within this bin*, keyed by class
    label); regression fills ``target_mean`` and ``target_iqr`` (``[q1, q3]``). The
    ``lo``/``hi``/``value`` triplet is also the predicate the frontend replays to the
    filtered-rows endpoint for the example-rows modal."""

    # camelCase aliases: the §05 models are persisted/serialized in the wire shape the
    # frontend reads (dict-valued fields like ``rates`` hold class LABELS — user data —
    # which aliasing leaves untouched, unlike a recursive key transform).
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    label: str
    kind: Literal["numeric", "nominal"]
    lo: float | None = None
    hi: float | None = None
    value: str | None = None
    count: int
    rates: dict[str, float] | None = None
    target_mean: float | None = None
    target_iqr: list[float] | None = None


class FeatureAttentionEntry(BaseModel):
    """One column's "attention" breakdown (Run page §05).

    ``merit`` carries the column's InfoGain importance for the classification bar
    (``None`` for regression); ``spread_share`` carries the regression variance share
    ("% of the spread", a 0..1 correlation-ratio η²; ``None`` for classification).
    ``bins`` are the column's value ranges, most-populated ordering preserved from
    WEKA."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    attribute: str
    index: int
    merit: float | None = None
    spread_share: float | None = None
    bins: list[AttentionBin]


class FeatureAttention(BaseModel):
    """Run-level "what the model paid attention to" evidence (Run page §05 redesign).

    ``task_type`` selects the render: ``classification`` uses ``class_labels`` (picker
    order), ``focus_class`` (the rarest class, default-selected, matching q3/q4), and
    ``base_rates`` (each class's overall share, for the baseline tick); ``regression``
    uses ``target_mean`` (the overall target average, the deviation-bar centre). The
    per-column detail lives in ``features``. Deterministic (never LLM); ``None`` on the
    report when the derivation was skipped or failed."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    task_type: Literal["classification", "regression"]
    class_labels: list[str] | None = None
    focus_class: str | None = None
    base_rates: dict[str, float] | None = None
    target_mean: float | None = None
    features: list[FeatureAttentionEntry]


class PredictionSignal(BaseModel):
    """One column's contribution to a *single* prediction (Predict page "What pushed it
    this way").

    Grounded entirely in the run's ``FeatureAttention``: the submitted value is located
    in one of the column's ``bins``, and ``rate`` is that bin's share of the predicted
    class against ``base_rate``, the class's share over the whole training set. This is
    a description of what the training data did in that bin — **never** a causal claim
    about the column, and never an attribution of the model's internals (which WEKA does
    not expose per-instance).

    ``direction`` is that comparison bucketed: ``toward`` when the bin over-represents
    the predicted class, ``against`` when it under-represents it. Regression runs have
    no class rates, so ``rate``/``base_rate`` carry the bin's target mean against the
    overall target mean instead. ``merit`` is the column's InfoGain weight, carried so
    the frontend can order signals the same way the Run page orders columns.
    """

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    column: str
    value: str
    bin_label: str
    direction: Literal["toward", "against", "neutral"]
    rate: float | None = None
    base_rate: float | None = None
    merit: float | None = None


class FlipHint(BaseModel):
    """A single-cell change that *actually* changed the predicted label (Predict page
    "Curious what would change it?").

    Found by re-scoring the participant's row with one cell perturbed and keeping only
    the perturbations WEKA returned a different label for — so unlike a signal, this is
    verified rather than inferred, and may be stated flatly. ``to_value`` is always drawn
    from a bin that exists in the training data, so the perturbed instance never falls
    outside the model's nominal domain.
    """

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    column: str
    from_value: str
    to_value: str
    flips_to: str
    confidence: float | None = None


class RecoveryDecision(BaseModel):
    """Recovery and Diagnosis Agent output (master §5.7).

    Limits (enforced in the worker, not here): 1 automatic retry per operation,
    2 total recovery attempts per model run; no arbitrary code; no silent
    target/metric/row changes; no unlimited loop."""

    diagnosis: str
    recovery_action: Literal[
        "retry",
        "exclude_column",
        "change_transformation",
        "ask_user",
        "stop",
    ]
    affected_column: str | None
    requires_confirmation: bool
    user_message: str


class ExpertiseAssessment(BaseModel):
    """Expertise calibration output (master §5.8)."""

    ml_expertise: Literal["beginner", "intermediate", "advanced"]
    domain_familiarity: Literal["low", "medium", "high"]
    confidence: float
    evidence: list[str]
    uncertain_dimensions: list[str]
    recommended_language: Literal[
        "high_scaffolding",
        "moderate_scaffolding",
        "low_scaffolding",
    ]
    prompt_version: str
    language_policy_version: str


class RubricItemScore(BaseModel):
    """One SPUR-style rubric item score (master §5.9). ``impact`` is 0 to 10."""

    rubric_id: str
    present: bool
    impact: int
    evidence_message_ids: list[str]


class SatisfactionAssessment(BaseModel):
    """SPUR-style offline satisfaction evaluator output (master §5.9).

    A ten-item positive and ten-item negative rubric gives a sat_score from -100
    to 100. This is a secondary behavioural measure; direct ratings are primary
    and must not be replaced by this."""

    positive_items: list[RubricItemScore]
    negative_items: list[RubricItemScore]
    positive_total: int
    negative_total: int
    sat_score: int
    rubric_version: str
    evaluator_prompt_version: str
    evaluator_model_version: str
