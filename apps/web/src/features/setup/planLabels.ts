/**
 * Stage 3 (Setup) plain-language label maps + summary helpers for the Experiment
 * Planner's plan. Split out of PlanSidebar so both the Experiment settings card
 * (ExperimentSettingsCard) and the review sidebar (PlanSidebar) can share them
 * without an import cycle.
 *
 * The agent only emits approved semantic ids; we never surface raw WEKA class
 * names. Unknown ids fall back to the raw string so the test fixture's human
 * sentences still render.
 */
import type { ChatPillItem } from "@/features/explore/ChatPills";
import type { ExperimentPlan } from "@/api/types";

// Short model names for the one-line checklist/step summary (e.g. "Baseline,
// decision tree, and ensemble for comparison").
export const MODEL_SHORT: Record<string, string> = {
  baseline: "baseline",
  interpretable_tree: "decision tree",
  linear_model: "linear model",
  ensemble: "ensemble",
  naive_bayes: "Naive Bayes",
  bayes_net: "Bayesian network",
  support_vector: "support vector machine",
  nearest_neighbor: "k-nearest neighbours",
  rule_based: "rule learner",
  one_rule: "one rule",
  decision_table: "decision table",
  random_tree: "random tree",
  fast_tree: "fast tree",
  boosted_trees: "boosted trees",
  bagged_trees: "bagged trees",
  neural_network: "neural network",
  partial_rules: "rule list",
  logistic_tree: "logistic tree",
  decision_stump: "decision stump",
  kstar: "K-star",
  locally_weighted: "locally weighted",
  simple_logistic: "simple logistic",
  logit_boost: "boosted stumps",
  random_committee: "random committee",
  random_subspace: "random subspaces",
  streaming_tree: "streaming tree",
  one_vs_rest: "one-vs-rest linear",
  stochastic_gradient: "SGD linear",
  voted_perceptron: "voted perceptron",
  multinomial_bayes: "multinomial Bayes",
};

// Plain-language summaries for the approved preprocessing ids (executor's closed
// set). Unknown ids fall back to the raw string. Kept short — the "why" line
// (PREP_WHY / plan.preprocessingRationale) now carries the reasoning.
export const PREP_SUMMARY: Record<string, string> = {
  impute_missing: "Fill in missing values automatically",
  one_hot_encode: "One-hot encode categorical columns",
  normalize: "Rescale numbers to a comparable range",
  standardize: "Rescale numbers to a comparable range",
  discretize_numeric: "Turn numbers into categories",
};

// Static per-step "why recommended" fallback, shown when the planner did not emit a
// dataset-specific reason (older plans, or a step it left unexplained). MIRRORS the
// backend `why` sentences in executor.py PREPROCESSING_STEPS — keep the two in sync.
export const PREP_WHY: Record<string, string> = {
  impute_missing: "Some rows have blanks, so we fill them in before training.",
  normalize:
    "Your numeric columns are on very different scales, so we rescale them to a common range.",
  standardize:
    "Your numeric columns have different spreads, so we rescale them to a common footing.",
  one_hot_encode: "Some columns are text categories, which models can't read directly.",
  discretize_numeric: "Some numeric columns work better grouped into bands.",
};

// What each step actually does to the user's data, as a clause that continues the step's
// own label ("One-hot encode categories" + "will expand …"). Feeds the message a
// preprocessing chat pill sends — the pill itself only shows "What is {label}?", so this
// is the detail the composer carries. A plain-language paraphrase of the backend
// `description` in executor.py PREPROCESSING_STEPS — keep the two in sync, same
// convention as PREP_SUMMARY / PREP_WHY. Deliberately static: the concepts are fixed, so
// there is nothing per-dataset to generate.
export const PREP_EFFECT: Record<string, string> = {
  impute_missing: "will replace blank cells with an estimated value",
  one_hot_encode: "will expand your text columns into separate yes/no columns",
  normalize: "will squeeze your numbers onto a common 0–1 scale",
  standardize: "will re-centre your numbers so they share a common spread",
  discretize_numeric: "will group your numbers into bands instead of exact values",
};

// Static per-model "why it's in the comparison" text for the step-4 card + model editor.
// Models have no per-dataset LLM rationale (unlike preprocessing), so this is the sole
// source of the "why" line. MIRRORS the backend `MODEL_DESCRIPTIONS` in executor.py in
// spirit (kept short and reader-facing) — keep the two roughly in sync.
export const MODEL_WHY: Record<string, string> = {
  baseline: "A dumb floor every real model must beat, so you can tell if learning happened.",
  interpretable_tree: "You can read its decisions as plain yes/no questions.",
  linear_model: "A simple, fast weighing of each input — a strong, transparent baseline.",
  ensemble: "Usually the most accurate, at the cost of being harder to read.",
  naive_bayes: "Fast and often surprisingly good, assuming inputs don't affect each other.",
  bayes_net: "Models how your inputs probabilistically depend on each other.",
  support_vector: "Finds the strongest possible boundary between classes.",
  nearest_neighbor: "Predicts by finding the most similar past rows.",
  rule_based: "Learns a short list of if-then rules you can read top to bottom.",
  one_rule: "The simplest possible model — one rule based on a single column.",
  decision_table: "Looks up the closest matching rows in a table of past examples.",
  random_tree: "A single tree built from a random subset of inputs.",
  fast_tree: "A quick, lightweight decision tree.",
  boosted_trees: "Chains many weak trees together, each correcting the last.",
  bagged_trees: "Averages many trees trained on random subsets of the data.",
  neural_network: "Flexible layers of weighted connections, at the cost of being hard to read.",
  partial_rules: "Reads as a list of rules, but grown from decision trees for better accuracy.",
  logistic_tree: "Combines a readable tree with small linear models for extra accuracy.",
  decision_stump: "One question only — a step above the baseline for sanity checks.",
  kstar: "Predicts from similar past rows, with a more flexible idea of similarity.",
  locally_weighted: "Fits a tiny model around each prediction's nearest neighbours.",
  simple_logistic: "A linear model that selects only the inputs that earn their place.",
  logit_boost: "Boosts many one-question trees into one stronger model.",
  random_committee: "Averages random trees from different starting points to steady predictions.",
  random_subspace: "Each tree sees a random subset of columns, which reduces overfitting.",
  streaming_tree: "Learns row by row — interesting to compare with the batch-built trees.",
  one_vs_rest: "Handles many categories by training one linear model per category.",
  stochastic_gradient: "A fast linear learner suited to large, two-category datasets.",
  voted_perceptron: "A classic, simple linear learner for two-category problems.",
  multinomial_bayes: "Strong on count-style data, such as word or event counts.",
};

// Display names for the three fixed preset slots the Experiment Planner proposes
// alongside its single top recommendation. MIRRORS the backend
// model_registry.PRESET_NAMES (kept in sync by convention, same as the other maps
// in this file) — this is the only place preset display names live on the frontend.
export const PRESET_LABELS: Record<string, string> = {
  recommended_starter: "Recommended starter",
  explainability_first: "Explainability-first",
  accuracy_oriented: "Accuracy-oriented",
};

// Human display names for every approved metric id (both task types). MIRRORS the backend
// metrics.METRIC_LABELS — kept in sync by convention, same as the other label maps here.
export const METRIC_LABELS: Record<string, string> = {
  accuracy: "Accuracy",
  f1: "Weighted F1",
  kappa: "Cohen's kappa",
  rmse: "RMSE",
  mae: "MAE",
  correlation: "Correlation coefficient",
};

// One plain sentence per metric, for the Setup metric editor's per-option explanation.
// MIRRORS the backend metrics.METRIC_DESCRIPTIONS — but the editor prefers the server's
// description (from MetricOption) when present; this is the static fallback.
export const METRIC_DESCRIPTIONS: Record<string, string> = {
  accuracy:
    "The share of rows the model labels correctly. Simple, but can look strong when one class dominates.",
  f1: "Balances catching each class against false alarms, averaged across classes by their size — fairer than accuracy when the classes are imbalanced.",
  kappa:
    "Accuracy corrected for what you'd get by guessing — 0 means no better than chance, 1 means perfect.",
  rmse: "Typical size of the prediction error, penalising big misses more heavily. Lower is better.",
  mae: "Average size of the prediction error, treating every miss equally. Lower is better.",
  correlation:
    "How closely predictions track the real values, from -1 to 1. Higher is better.",
};

// Display names for the two evaluation methods the Experiment Planner may choose
// (glamli_contracts.ExperimentPlan.evaluation_method — a closed two-value Literal).
// MIRRORS the backend _EVALUATION_METHODS set — kept in sync by convention, same as
// the other label maps in this file.
export const EVAL_METHOD_LABELS: Record<string, string> = {
  cross_validation: "Cross-validation",
  percentage_split: "A held-out split",
};

export function evalMethodLabel(id: string): string {
  return EVAL_METHOD_LABELS[id] ?? id;
}

export function metricLabel(id: string): string {
  return METRIC_LABELS[id] ?? id.toLowerCase();
}

/** Oxford-join a list ("a", "a and b", "a, b, and c"). */
export function joinList(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

export function preprocessingSummary(steps: string[]): string {
  if (steps.length === 0) return "No changes needed — your data is used as it is.";
  return steps.map((s) => PREP_SUMMARY[s] ?? s).join("; ") + ".";
}

/** Terse "current setting" value for the Experiment settings card's Prepare-the-data
 *  row — the first step's short label (no trailing period, no "; " joins). */
export function preprocessingCurrentSetting(steps: string[]): string {
  if (steps.length === 0) return "No changes";
  const first = PREP_SUMMARY[steps[0]] ?? steps[0];
  return steps.length > 1 ? `${first} + ${steps.length - 1} more` : first;
}

/**
 * Resolve one step's "why recommended" text from the FROZEN original recommendation:
 * the planner's dataset-specific reason if present and non-empty, else the static
 * fallback sentence, else "" (unknown id). Reads recommendedPreprocessingRationale (not
 * the live rationale) so the text stays pinned to the original proposal, not the edit.
 */
export function preprocessingWhyFor(plan: ExperimentPlan, id: string): string {
  const dynamic = plan.recommendedPreprocessingRationale?.[id];
  if (dynamic && dynamic.trim()) return dynamic.trim();
  return PREP_WHY[id] ?? "";
}

/**
 * The message one preprocessing pill sends: what the step does, then the ask, anchored to
 * the user's own file so the assistant answers about their data rather than in the
 * abstract. Starts with the step's own (capitalised) label, so it reads as a sentence.
 * `dataset` is required — callers pass their own fallback (see PreprocessingModal) so this
 * can never render "in the context of undefined".
 */
export function preprocessingMessage(label: string, id: string, dataset: string): string {
  return (
    `${label} ${PREP_EFFECT[id]}. ` +
    `Can you explain in detail what this is in the context of ${dataset}?`
  );
}

/**
 * Follow-up pills for the preprocessing options currently on offer — one per option, in
 * option order, so every checkbox the user can see has a matching question. Driven by the
 * OPTIONS shown rather than the user's ticked selection, so the row doesn't churn as boxes
 * are toggled.
 *
 * Each pill shows a short "What is {label}?" — matching the checkbox right above it — but
 * sends the fuller `preprocessingMessage`. An option with no PREP_EFFECT entry is skipped,
 * since there'd be no consequence clause to state.
 */
export function preprocessingQuestions(
  options: { id: string; label: string }[],
  dataset: string,
): ChatPillItem[] {
  const out: ChatPillItem[] = [];
  for (const opt of options) {
    if (!PREP_EFFECT[opt.id]) continue;
    out.push({
      label: `What is ${opt.label}?`,
      message: preprocessingMessage(opt.label, opt.id, dataset),
    });
  }
  return out;
}

/**
 * True when the plan's CURRENT steps are exactly the system's original recommendation
 * (order-independent). Drives the step-3 card's "Recommended" pill: it shows only while
 * the user hasn't diverged from the recommendation, so the single pill never appears to
 * label an edited (non-recommended) selection as recommended.
 */
export function isRecommendedSelection(plan: ExperimentPlan): boolean {
  const current = plan.preprocessingSteps;
  const recommended = plan.recommendedPreprocessingSteps;
  if (recommended.length === 0 || current.length !== recommended.length) return false;
  const currentSet = new Set(current);
  return recommended.every((s) => currentSet.has(s));
}

/**
 * The single "Why" line for the compact step-3 card: the first ORIGINALLY-recommended
 * step's reason. Pinned to the recommendation (not the current selection), so it does
 * not drift on edit. The full per-step breakdown lives in the editor modal.
 */
export function preprocessingWhy(plan: ExperimentPlan): string {
  const first = plan.recommendedPreprocessingSteps[0];
  return first ? preprocessingWhyFor(plan, first) : "";
}

export function modelsSummary(ids: string[]): string {
  if (ids.length === 0) return "A set of models is compared.";
  return capitalize(joinList(ids.map((id) => MODEL_SHORT[id] ?? id))) + " for comparison.";
}

/** Terse "current setting" value for the Experiment settings card's
 *  Choose-models-to-compare row, e.g. "4 model families". */
export function modelsCountSummary(ids: string[]): string {
  return `${ids.length} model famil${ids.length === 1 ? "y" : "ies"}`;
}

/**
 * True when the plan's CURRENT candidate models are exactly the system's original
 * recommendation (order-independent). Drives the step-4 card's "Recommended" pill: it
 * shows only while the user hasn't diverged from the recommendation, so the single pill
 * never appears to label an edited (non-recommended) model set as recommended. Mirrors
 * `isRecommendedSelection` for preprocessing.
 */
export function isRecommendedModelSelection(plan: ExperimentPlan): boolean {
  const current = plan.candidateModelIds;
  const recommended = plan.recommendedModelIds;
  if (recommended.length === 0 || current.length !== recommended.length) return false;
  const currentSet = new Set(current);
  return recommended.every((m) => currentSet.has(m));
}

/** One model's static "why it's compared" text (or "" for an unknown id). */
export function modelWhyFor(id: string): string {
  return MODEL_WHY[id] ?? "";
}

/** The display label for the plan's currently active preset, or null if the current
 *  model selection doesn't exactly match any preset (i.e. a custom selection). */
export function activePresetLabel(plan: ExperimentPlan): string | null {
  if (!plan.activePreset) return null;
  return PRESET_LABELS[plan.activePreset] ?? null;
}

/**
 * The single "Why" line for the compact step-4 card: the first ORIGINALLY-recommended
 * model's reason (skipping baseline, which is always present and self-explanatory, unless
 * it is the only recommended model). Pinned to the recommendation, not the current
 * selection, so it does not drift on edit.
 */
export function modelWhy(plan: ExperimentPlan): string {
  const recommended = plan.recommendedModelIds;
  const lead = recommended.find((m) => m !== "baseline") ?? recommended[0];
  return lead ? modelWhyFor(lead) : "";
}

export function evaluationSummary(plan: ExperimentPlan): string {
  if (!plan.evaluationMethod) {
    return "Evaluation method chosen at run time.";
  }
  return `${evalMethodLabel(plan.evaluationMethod)}.`;
}

/**
 * True when the plan's CURRENT evaluation method is exactly the system's original
 * recommendation. Drives the step-5 card's "Recommended" pill: it shows only while
 * the user hasn't diverged from the recommendation, mirroring
 * `isRecommendedSelection`/`isRecommendedModelSelection` for a single-scalar field.
 */
export function isRecommendedEvaluationSelection(plan: ExperimentPlan): boolean {
  return (
    plan.recommendedEvaluationMethod != null &&
    plan.evaluationMethod === plan.recommendedEvaluationMethod
  );
}

/** One-line metric summary: the primary plus a count of secondaries. */
export function metricsSummary(primary: string | null, secondary: string[]): string {
  if (!primary) return "Metric chosen at run time.";
  const base = metricLabel(primary);
  return secondary.length > 0
    ? `${base}, plus ${secondary.length} for context.`
    : `${base}.`;
}

/** Terse "current setting" value for the Experiment settings card's metric row, e.g.
 *  "Weighted F1" or "Weighted F1 + 1 more". Mirrors modelsCountSummary /
 *  preprocessingCurrentSetting. */
export function metricCurrentSetting(plan: ExperimentPlan): string {
  if (!plan.primaryMetric) return "…";
  const base = metricLabel(plan.primaryMetric);
  return plan.secondaryMetrics.length > 0
    ? `${base} + ${plan.secondaryMetrics.length} more`
    : base;
}

/**
 * True when the plan's CURRENT primary metric is exactly the system's original
 * recommendation. Drives the step-4 metric "Recommended" pill: it shows only while the
 * user hasn't diverged from the recommended primary, mirroring
 * `isRecommendedEvaluationSelection` for a single-scalar field. (Secondary metrics do
 * not affect the pill — the winning-model choice is the primary alone.)
 */
export function isRecommendedMetricSelection(plan: ExperimentPlan): boolean {
  return (
    plan.recommendedPrimaryMetric != null &&
    plan.primaryMetric === plan.recommendedPrimaryMetric
  );
}
