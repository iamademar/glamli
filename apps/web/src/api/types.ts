/**
 * Hand-written request/response types for THIS increment (Plan 02).
 *
 * These mirror the prototype's data shapes (data.jsx). Everything the stages
 * consume is typed here. When real endpoints land (slice 05+), the generated
 * `@glamli/contracts/api` types replace these where the wire shape matches; the
 * mock layer keeps these as its internal model.
 */

export type ColumnType = "numeric" | "categorical" | "boolean";

/**
 * WEKA-native attribute type. Unlike the collapsed UI {@link ColumnType}, this keeps
 * the nominal/string/date distinction WEKA actually reports — the /domain type-override
 * dropdown needs it to offer faithful, WEKA-real conversions.
 */
export type WekaColumnType =
  | "numeric"
  | "nominal"
  | "string"
  | "date"
  // Not a real WEKA attribute type: an override *target* meaning "cast to nominal by
  // discretizing into ranges". The server returns it in `convertibleTo` and accepts it
  // as `typeOverride`, so it belongs in this union — the type dropdown selects it like
  // any other option.
  | "nominal_binned";

/**
 * How a binned numeric → nominal cast chooses its cut points. Mirrors
 * `BIN_STRATEGIES` in apps/api type_override.py:
 *  - `width`      equal-width intervals (WEKA `-B`) — the default when unset
 *  - `freq`       equal-frequency, roughly equal rows per bin (WEKA `-F`)
 *  - `supervised` cut points learned from the target (supervised Discretize; needs a
 *                 categorical target and takes NO bin count)
 */
export type BinStrategy = "width" | "freq" | "supervised";

/**
 * Optional refinements to a column's type override, all absent by default so an
 * untouched column keeps its historical WEKA behaviour. `binAuto` is separate from
 * `bins` because WEKA's `-O` ignores `-B`, turning the count into a ceiling.
 */
export interface TypeOverrideOptions {
  /** WEKA `-B` — bin count for a `nominal_binned` cast. */
  bins?: number;
  binStrategy?: BinStrategy;
  /** WEKA `-O` — let WEKA optimise the bin count (equal-width only). */
  binAuto?: boolean;
  /** WEKA `-N` — min rows a value needs to survive as its own category; 0/absent = off. */
  mergeMin?: number;
}

/** Inclusive bin-count bounds, mirroring MIN_BINS/MAX_BINS in type_override.py. */
export const MIN_BINS = 2;
export const MAX_BINS = 20;
export const DEFAULT_BINS = 10;

/** A column as it appears in a fixture or a parsed file. */
export interface Column {
  name: string;
  type: ColumnType;
  /**
   * Nominal value set for categorical/boolean columns of a real WEKA-backed
   * profile (drives the Data Preview filter's value dropdown). Absent for
   * numeric columns and for mock fixtures (which derive values from preview).
   */
  values?: string[];
  /**
   * Raw WEKA type of the column (real WEKA-backed uploads only; absent for mock
   * fixtures). Drives the /domain type-override select's current value.
   */
  wekaType?: WekaColumnType;
  /**
   * WEKA-native types this column can be converted to (server-computed from the real
   * type; see apps/api type_override.py). Empty/absent when no conversion is offered.
   */
  convertibleTo?: WekaColumnType[];
}

/** A column within the merged schema, carrying its role and (for shared cols) sources. */
export interface SchemaColumn extends Column {
  role?: "normal" | "joinKey";
  sourceIds?: string[];
}

export type FileStatus = "parsed" | "classifying" | "refused";

/** A fixture: the canonical dataset definition keyed by name in FILE_FIXTURES. */
export interface Fixture {
  name: string;
  size: string;
  rows: number;
  cols: number;
  blurb: string;
  columns: Column[];
  preview: PreviewRow[];
}

export type PreviewCell = string | number;
export type PreviewRow = PreviewCell[];

/** A parsed file entry stored in `files[]`. */
export interface ParsedFile {
  id: string;
  name: string;
  size: string;
  rows: number;
  cols: number;
  blurb: string;
  columns: Column[];
  preview: PreviewRow[];
  status: FileStatus;
  /**
   * Server dataset id (`dataset_…`) when this file was a real WEKA-backed upload
   * (slice 05). Absent for mock/fixture files. Explore uses it to fetch the real
   * profile instead of synthesizing rows.
   */
  datasetId?: string;
  /** Transient flags used while the upload animation runs. */
  _pending?: "parsing" | "classifying";
  _progress?: number;
}

/** Coercion record when a concat changes a column's type. */
export interface TypeCoercion {
  col: string;
  from: ColumnType;
  to: ColumnType;
}

/** The result of classifying a candidate file against the prior schema. */
export interface MergeResult {
  kind: "join" | "concat" | "refused";
  keys?: [string, string][];
  coercions?: TypeCoercion[];
  stats: {
    sharedSchema?: string;
    overlap?: number;
    resultRows: number;
    resultCols: number;
  };
}

/** One source-file group within the merged schema. */
export interface SchemaGroup {
  fileId: string;
  name: string;
  columns: SchemaColumn[];
}

/** The derived column model that the stages render (mergedSchema output). */
export interface MergedSchema {
  rows: number;
  cols: number;
  parsedCount: number;
  sharedColumns: SchemaColumn[];
  groups: SchemaGroup[];
  joinKeys: [string, string, string, string][];
}

export type TaskType = "classification" | "regression" | "clustering";

/** Task description derived from a target column + explicit task type. */
export interface TaskInfo {
  kind: "classification" | "regression" | "multiclass" | "clustering";
  phrase: string;
  metric: string;
}

/** A mocked AutoML candidate model row. */
export interface ModelPlan {
  name: string;
  score: number;
  time: string;
  best?: boolean;
}

/** A mocked AutoML step. */
export interface AutomlStep {
  label: string;
  t: number;
}

/**
 * The Results Explainer's plain-language explanation of a verified result
 * (mirrors glamli_contracts.UserExplanation). Distinguishes model evidence from
 * interpretation; makes no guarantees or causal claims.
 */
export interface UserExplanation {
  summary: string;
  whatWentWell: string[];
  limitations: string[];
  appropriateUse: string;
  inappropriateUse: string;
  suggestedNextAction: string | null;
}

/**
 * One column's contribution to a single prediction (mirrors
 * glamli_contracts.PredictionSignal). Grounded in the run's feature-attention bins:
 * `rate` is the predicted class's share *within the bin the submitted value fell into*,
 * against `baseRate`, its share across the whole training set. A statement about the
 * training data, never a causal claim about the column. For a regression run the pair
 * carries the bin's target mean against the overall mean instead.
 */
export interface PredictionSignal {
  column: string;
  value: string;
  binLabel: string;
  direction: "toward" | "against" | "neutral";
  rate: number | null;
  baseRate: number | null;
  merit: number | null;
}

/**
 * A single-cell change that actually produced a different label (mirrors
 * glamli_contracts.FlipHint). Verified by re-scoring the row through WEKA rather than
 * inferred, so unlike a signal it can be stated flatly.
 */
export interface FlipHint {
  column: string;
  fromValue: string;
  toValue: string;
  flipsTo: string;
  confidence: number | null;
}

/**
 * The verified single-row prediction from `POST /api/predictions` (slice 10).
 * Exactly one of `predictedClass` (nominal target) / `predictedValue` (numeric)
 * is meaningful; `distribution` + `confidence` are present for a nominal target
 * only — `confidence` is the model's own highest class probability, not a mock.
 *
 * `signals` and `flipHints` are the deterministic evidence behind the answer. Both are
 * empty when the run has no feature-attention to derive from (older runs), in which
 * case the page simply omits those panels.
 */
export interface PredictResult {
  id: string;
  modelRunId: string;
  /** The leaderboard candidate that produced this prediction (null = the run's selected model). */
  modelId: string | null;
  predictedClass: string | null;
  predictedValue: number | null;
  distribution: Record<string, number> | null;
  confidence: number | null;
  explanation: UserExplanation | null;
  signals?: PredictionSignal[];
  flipHints?: FlipHint[];
}

/** A seeded test case (legacy prototype shape, retained). */
export interface TestCase {
  id: number;
  name: string;
  inputs: Record<string, string | number>;
  expected: string;
  predicted: string | null;
  confidence: number | null;
}

/**
 * The Experiment Planner agent's plan, persisted and projected to the wire
 * (plan 08, master §5.4). `candidateModelIds` are semantic ids (baseline,
 * interpretable_tree, linear_model, ensemble); `confirmed` drives the Run gate.
 */
export interface ExperimentPlan {
  id: string;
  datasetId: string;
  version: number;
  taskType: "classification" | "regression" | null;
  targetColumn: string | null;
  excludedColumns: string[];
  preprocessingSteps: string[];
  /** step id → dataset-specific reason the planner recommended it (may be empty). */
  preprocessingRationale: Record<string, string>;
  /** Frozen snapshot of the planner's ORIGINAL recommended steps — pins the pill so it
   *  doesn't drift when the user edits the plan. */
  recommendedPreprocessingSteps: string[];
  /** Frozen snapshot of the planner's ORIGINAL per-step reasons — pins the "why". */
  recommendedPreprocessingRationale: Record<string, string>;
  candidateModelIds: string[];
  /** Frozen snapshot of the planner's ORIGINAL candidate models — pins the step-4
   *  "Recommended" pill so it doesn't drift when the user edits the models. */
  recommendedModelIds: string[];
  /** Frozen snapshot of the planner's ORIGINAL three named model presets (preset name
   *  -> model ids), offered alongside recommendedModelIds so the model editor can show
   *  a preset picker. Empty for plans saved before presets existed. */
  presetModelIds: Record<string, string[]>;
  /** Frozen snapshot of each preset's one-line description, keyed the same as
   *  presetModelIds. */
  presetDescriptions: Record<string, string>;
  /** The preset name whose model set exactly matches candidateModelIds (order
   *  independent), or null if the user has edited into a custom selection. */
  activePreset: string | null;
  evaluationMethod: string | null;
  /** Evaluation-editor parameters (Setup step 5). Not LLM-chosen — every plan starts
   *  at the server's defaults (experiment_plan_service.DEFAULT_*) and these are
   *  purely user-editable. */
  cvFolds: number;
  splitSeed: number;
  splitTrainPercent: number;
  splitPreserveOrder: boolean;
  /** Frozen snapshot of the planner's ORIGINAL evaluation method — pins the step-5
   *  "Recommended" pill so it doesn't drift when the user edits the method/params. */
  recommendedEvaluationMethod: string | null;
  primaryMetric: string | null;
  /** Frozen snapshot of the planner's ORIGINAL primary metric — pins the step-4 metric
   *  "Recommended" pill so it doesn't drift when the user edits the metric. */
  recommendedPrimaryMetric: string | null;
  secondaryMetrics: string[];
  rationale: string | null;
  limitations: string[];
  requiresUserConfirmation: boolean;
  confirmed: boolean;
}

/**
 * A deterministic model run's lifecycle state (plan 09, master §8 Stage 4). The
 * same named strings the backend persists and streams over SSE — no fake
 * percentages, just named stages.
 */
export type RunStatus =
  | "queued"
  | "validating"
  | "preparing_data"
  | "training_baseline"
  | "training_candidates"
  | "evaluating"
  | "running_diagnostics"
  | "selecting_model"
  | "generating_explanation"
  | "completed"
  | "failed"
  | "cancelled";

/** One candidate model's result within a ModelReport (master §5.6). */
export interface CandidateResult {
  id: string;
  modelId: string;
  modelLabel: string;
  primaryMetricValue: number | null;
  secondaryMetrics: Record<string, number>;
  /** Per-fold CV spread (review item 2): {metric, folds, scores, mean, std, min, max}. */
  cvVariation?: CvVariation | null;
  rank: number | null;
  isSelected: boolean;
  isBaseline: boolean;
  failed: boolean;
  /** Why this candidate was unusable, when `failed` (surfaced on a failed run). */
  error?: string | null;
}

/** Per-fold cross-validation spread (review item 2 — CV variation). */
export interface CvVariation {
  /**
   * The metric these fold scores are in — "accuracy" or "rmse", fixed by the WEKA service
   * regardless of the plan's primary metric. On an f1 or kappa run this is a DIFFERENT
   * quantity than the headline score, so copy reading these fields must name this metric
   * rather than implying it is the one in the hero tile.
   */
  metric: string;
  folds: number;
  scores: number[];
  mean: number;
  std: number;
  min: number;
  max: number;
  /**
   * Mean score on the rows each fold TRAINED on, and the sign-corrected train-minus-CV
   * `gap` (positive always means "better on data it had already seen", for accuracy and
   * rmse alike). Produced by the WEKA service alongside the fields above and carried here
   * untouched — every hop server-side types `cv_variation` as an open dict, so these
   * arrive on the wire today with no backend change. Optional because runs predating the
   * per-fold resubstitution pass have the block without them.
   */
  trainMean?: number;
  gap?: number;
}

/** The verified model report the executor produces (master §5.6). */
export interface ModelReport {
  selectedModelId: string;
  selectedModelLabel: string;
  primaryMetricName: string;
  primaryMetricValue: number;
  baselineMetricValue: number;
  confusionMatrix: number[][] | null;
  classDistribution: Record<string, number> | null;
  residualSummary: Record<string, unknown> | null;
  /** Run-level review diagnostics (items 5 & 6). Null on old runs. */
  featureRanking?: FeatureRankEntry[] | null;
  learningCurve?: LearningCurvePoint[] | null;
  /** §05 "what it paid attention to" evidence. Null on old runs / failed derivation. */
  featureAttention?: FeatureAttention | null;
  diagnostics?: Record<string, unknown> | null;
  limitations: string[];
  warnings: string[];
}

/** One InfoGain-ranked column (review item 5 — learned features / leakage). */
export interface FeatureRankEntry {
  index: number;
  attribute: string;
  merit: number;
}

/** One point of the learning curve (review item 5 — overfitting). */
export interface LearningCurvePoint {
  fraction: number;
  trainSize: number;
  metric: number;
}

/**
 * One value range of a feature in the Run page §05 "attention" view (mirrors
 * glamli_contracts.AttentionBin). Numeric bins carry `lo`/`hi`; nominal carry `value`.
 * Classification fills `rates` (each class's share within this bin, keyed by label);
 * regression fills `targetMean` + `targetIqr` (`[q1, q3]`). The lo/hi/value triplet is
 * the predicate the modal replays to the attention-rows endpoint.
 */
export interface AttentionBin {
  label: string;
  kind: "numeric" | "nominal";
  lo?: number | null;
  hi?: number | null;
  value?: string | null;
  count: number;
  rates?: Record<string, number> | null;
  targetMean?: number | null;
  targetIqr?: [number, number] | null;
}

/** One column's §05 "attention" breakdown (mirrors glamli_contracts.FeatureAttentionEntry). */
export interface FeatureAttentionEntry {
  attribute: string;
  index: number;
  /** InfoGain importance (classification bar); null for regression. */
  merit?: number | null;
  /** Regression variance share 0..1 ("% of the spread"); null for classification. */
  spreadShare?: number | null;
  bins: AttentionBin[];
}

/**
 * Run-level "what the model paid attention to" evidence (mirrors
 * glamli_contracts.FeatureAttention). `taskType` selects the render: classification uses
 * `classLabels`/`focusClass`/`baseRates`; regression uses `targetMean`. Null on old runs.
 */
export interface FeatureAttention {
  taskType: "classification" | "regression";
  classLabels?: string[] | null;
  focusClass?: string | null;
  baseRates?: Record<string, number> | null;
  targetMean?: number | null;
  features: FeatureAttentionEntry[];
}

/** A sample of real rows behind a §05 bin (mirrors AttentionRowsResponse). */
export interface AttentionRows {
  attribute: string;
  classAttribute: string;
  matched: number;
  sampled: number;
  rows: Array<Record<string, string | number | null>>;
}

/** One answered question on a Model Card (mirrors glamli_contracts.ModelCardAnswer). */
export interface ModelCardAnswer {
  answer: string;
  groundedIn: string[];
  computed: boolean;
}

/** The Model Card's holistic verdict status (mirrors glamli_contracts.VerdictStatus). */
export type ModelCardVerdictStatus =
  | "recommended"
  | "use_with_caution"
  | "needs_review"
  | "not_recommended"
  | "baseline_only";

/** The Model Card's holistic verdict (mirrors glamli_contracts.ModelCardVerdict). */
export interface ModelCardVerdict {
  status: ModelCardVerdictStatus;
  headline: string;
  explanation: string;
}

/**
 * Per-class recall for a binary classification candidate's minority class
 * (mirrors glamli_contracts.MinorityRecallStat). Present only for binary
 * classification candidates with a usable confusion matrix.
 */
export interface MinorityRecallStat {
  classLabel: string;
  recall: number;
  actual: number;
  found: number;
  missed: number;
}

/**
 * Per-candidate Model Card — a holistic verdict, an optional minority-class
 * recall stat, and 8 of the 10 classic ML model-card checklist questions
 * (mirrors glamli_contracts.ModelCard). "Stability" and "Fairness/cohorts" are out of
 * scope by product decision (no per-fold data and no cohort infrastructure exist).
 */
export interface ModelCard {
  verdict: ModelCardVerdict;
  minorityClassRecall: MinorityRecallStat | null;
  confusionMatrix: number[][] | null;
  classLabels: string[] | null;
  baseline: ModelCardAnswer;
  generalization: ModelCardAnswer;
  metricFit: ModelCardAnswer;
  errors: ModelCardAnswer;
  leakage: ModelCardAnswer;
  features: ModelCardAnswer;
  usefulness: ModelCardAnswer;
  documentation: ModelCardAnswer;
  /** Review-checklist additions. Optional/null on old cached cards. */
  cvVariation?: ModelCardAnswer | null;
  overfitting?: ModelCardAnswer | null;
  /** Raw evidence for the review visuals (deterministic passthrough). */
  featureRanking?: FeatureRankEntry[] | null;
  residualPoints?: ResidualPoint[] | null;
  /** The 6 minimum-review buckets; null on old cards (UI falls back to the flat grid). */
  reviewSections?: ReviewSection[] | null;
}

/** One sampled residual point (review item 3 — regression error plot). */
export interface ResidualPoint {
  index: number;
  actual: number;
  predicted: number;
  residual: number;
}

/** One bucket of the 6-item minimum review (mirrors glamli_contracts.ReviewSection). */
export interface ReviewSection {
  key: string;
  title: string;
  answerKeys: string[];
}

/** A model run projected to the wire. `report`/`candidates` land once completed. */
export interface ModelRun {
  id: string;
  experimentPlanId: string;
  datasetId: string;
  studySessionId: string;
  status: RunStatus;
  stage: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  report: ModelReport | null;
  candidates: CandidateResult[];
}
