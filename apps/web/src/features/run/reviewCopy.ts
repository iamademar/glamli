/**
 * Tier-varied copy for the Run results page's six review questions (mirrors the
 * register pattern in features/domain/domainLabels.ts: every user gets the same
 * substance in their own voice — beginner asks the plain question, intermediate
 * names the technique, advanced talks methodology). Dataset facts (metric name,
 * baseline, class names, fold count) are interpolated from the verified report,
 * never hard-coded. The register is chosen by the user's mlExpertise profile
 * setting — there is deliberately NO in-page level toggle.
 */
import type { MlExpertise } from "@/api/auth";
import type { OverallFamiliarity } from "@/api/datasetFamiliarity";
import type { ModelCardVerdictStatus } from "@/api/types";

import type { GeneralizesBand, VerdictBand } from "./reviewMetrics";

/** Display name per Model Card verdict status — the hero pill and the winner's row badge. */
export const STATUS_LABEL: Record<ModelCardVerdictStatus, string> = {
  recommended: "Recommended",
  use_with_caution: "Use with caution",
  needs_review: "Needs review",
  not_recommended: "Not recommended",
  baseline_only: "Baseline only",
};

/** Colour class per verdict status. Colour is SUBSTANCE, not register: it never varies by tier. */
export const STATUS_CLASS: Record<ModelCardVerdictStatus, string> = {
  recommended: "good",
  use_with_caution: "warn",
  needs_review: "warn",
  not_recommended: "danger",
  baseline_only: "neutral",
};

/**
 * Q1 deliberately carries NO metric-provenance clause. The primary metric genuinely is
 * fixed before training (the plan pins it and the executor only reads it), but saying so
 * here answers a question the reader has not asked: it only lands for someone who already
 * suspects the metric could have been picked to flatter the result, and raising that
 * suspicion in order to dismiss it reads as protesting too much. Provenance is a
 * methodology claim and belongs where a reader is weighing deployment — the Model Card
 * ships it (see the backend's metric-fit answer in `model_card_service`).
 */

export interface ReviewCopyContext {
  /** Primary metric's friendly LABEL ("Accuracy", "Weighted F1", "RMSE") — sentence-initial. */
  metricName: string;
  /** The same metric mid-sentence ("accuracy", "weighted F1", "RMSE"). */
  metricInline: string;
  /** Formatted best-model score, e.g. "0.906". */
  bestScore: string;
  /** Formatted baseline score, e.g. "0.883". */
  baselineScore: string;
  /**
   * The best/baseline scores in the READER's register — "90.6%" for a beginner on a
   * percentage metric, else the same decimals as `bestScore`/`baselineScore` above. Q1
   * uses these so its sentence agrees with the hero tile; the leaderboard and the Q6
   * prompt keep consuming the plain decimals.
   */
  bestDisplay: string;
  baselineDisplay: string;
  /** Q1's verdict, computed in reviewMetrics — the thresholds are a numeric judgement. */
  verdict: VerdictBand;
  /** Signed `best - baseline` at 3dp, NOT direction-corrected (advanced Q1 only). */
  uplift: string;
  /** True when a SMALLER score is the better model — Q1 states the direction when so. */
  lowerIsBetter: boolean;
  taskType: "classification" | "regression";
  /** Majority class + rounded share %, classification only. */
  majorityLabel: string | null;
  majorityPct: number | null;
  /** Minority class label, binary classification only. */
  minorityLabel: string | null;
  /**
   * Share of real minority-class rows the model MISSES, as a rounded percent — the one
   * number that lets Q3's intro name the mistake instead of describing the chart. Null
   * whenever `minorityLabel` is, so the two are always read together.
   */
  minorityMissedPct: number | null;
  /** CV fold count when fold data exists. */
  folds: number | null;
  /** Number of candidate models trained (baseline included). */
  candidateCount: number;
  /** Q2's verdict, computed in reviewMetrics — like `verdict`, a numeric judgement. */
  generalizes: GeneralizesBand;
  /**
   * The metric the FOLD scores are in, mid-sentence ("accuracy", "RMSE") — deliberately
   * separate from `metricInline` above. The WEKA service fixes fold scoring to
   * accuracy/rmse whatever the plan's primary metric is, so on an f1 or kappa run Q2 is
   * describing a different quantity than Q1 and has to say which. Null when there are no
   * folds to describe.
   */
  cvMetricInline: string | null;
  /**
   * The fold range as the reader's register renders it ("88.1% to 91.4%", or plain
   * decimals outside beginner) — Q2 quotes it to make "its score moved around" concrete.
   * Null when there is no fold data.
   */
  cvRangeDisplay: string | null;
  /**
   * The user's self-reported familiarity with THIS dataset, or null when unanswered or
   * still loading. It selects a closing reference clause only: someone who knows the data
   * can judge whether a swing matters, someone who does not needs telling whether it is
   * ordinary. It must never change the verdict — that stays purely numeric, so the same
   * run cannot read as safer to a user who happened to tick "familiar".
   */
  familiarity: OverallFamiliarity | null;
}

export interface QuestionCopy {
  title: string;
  intro: string;
}

export interface ReviewCopy {
  q1: QuestionCopy;
  q2: QuestionCopy;
  q3: QuestionCopy;
  q4: QuestionCopy;
  q5: QuestionCopy;
  q6: QuestionCopy;
}

/** Anchor-chip labels for the table of contents (same in every register). */
export const TOC_LABELS: { href: string; label: string }[] = [
  { href: "#q1", label: "01 · Better than a guess?" },
  { href: "#q2", label: "02 · New data?" },
  { href: "#q3", label: "03 · Mistakes" },
  { href: "#q4", label: "04 · Weak spots" },
  { href: "#q5", label: "05 · What it learned" },
  { href: "#q6", label: "06 · Should you use it?" },
];

/**
 * Done-state hero heading + lede, in the register of the user's ML-expertise tier
 * (mirrors reviewCopy: same substance, three voices). Advanced also swaps the heading
 * from "Your model is ready" to the outcome-first "Best model selected". Static — no
 * dataset facts to interpolate here — so a flat per-tier table, not a builder.
 */
export const RESULTS_HEADER: Record<MlExpertise, { title: string; lede: string }> = {
  beginner: {
    title: "Your model is ready",
    lede: "I tested the models approved for your project using your data and selected the one that performed best. This page shows what I tested, the ranking of chosen models, and what you can do next.",
  },
  intermediate: {
    title: "Your model is ready",
    lede: "I trained and compared the approved models on your data, then selected the strongest performer based on the validation results. The model comparison, key metrics, and selection rationale are all here.",
  },
  advanced: {
    title: "Best model selected",
    lede: "I trained and evaluated the approved candidate models, then selected the top performer using the configured validation strategy and optimization metric. This page contains the leaderboard, diagnostics, configuration, and selection rationale.",
  },
};

/**
 * Per-tier one-line "what it is" description for each winning model, keyed by the exact
 * participant-facing label the backend emits (executor.py MODEL_LABELS →
 * report.selectedModelLabel). Same substance in three registers, mirroring reviewCopy:
 * beginner = plain analogy, intermediate = names the technique, advanced = the method.
 * Name-matched, never LLM. Keep the keys in sync with MODEL_LABELS; an unknown label
 * falls back to GENERIC_BLURB in modelFamilyBlurb.
 */
const MODEL_BLURBS: Record<string, Record<MlExpertise, string>> = {
  // Baseline & linear
  "Baseline (most-frequent)": {
    beginner:
      "Always answers with the most common value in the data — the floor every model has to beat.",
    intermediate:
      "Predicts the majority class (or mean) regardless of the inputs — the reference floor.",
    advanced: "ZeroR: predicts the modal class / target mean; the no-skill reference baseline.",
  },
  "Linear model": {
    beginner: "A single equation that weighs each column and adds them up to estimate the answer.",
    intermediate: "A linear model — logistic or linear regression — that fits one weight per column.",
    advanced:
      "Logistic/linear regression: a linear combination of features fit by (regularised) likelihood/least squares.",
  },
  "Support vector machine": {
    beginner: "Finds the boundary that separates the answers with the widest possible margin.",
    intermediate:
      "Fits the maximum-margin boundary between classes (SMO), optionally via a kernel.",
    advanced: "SMO/SMOreg: max-margin hyperplane via sequential minimal optimisation over a kernel.",
  },
  "Neural network": {
    beginner: "Layers of weighted connections that bend to fit patterns a straight line would miss.",
    intermediate:
      "A multilayer perceptron: stacked layers of weighted units trained by backpropagation.",
    advanced:
      "MultilayerPerceptron: fully-connected feedforward net trained by backpropagation with sigmoid units.",
  },
  "Simple logistic": {
    beginner: "A careful linear model that keeps only the columns it actually needs.",
    intermediate: "Logistic regression built by boosting, with automatic feature selection.",
    advanced:
      "SimpleLogistic: additive logistic regression fit by LogitBoost with cross-validated stopping.",
  },
  "One-vs-rest linear": {
    beginner:
      "Splits a many-category problem into one linear model per category, then picks the most confident.",
    intermediate:
      "A one-vs-rest wrapper training one linear model per class and taking the most confident.",
    advanced:
      "MultiClassClassifier: one-vs-rest decomposition wrapping a Logistic base learner per class.",
  },
  "Stochastic gradient descent": {
    beginner: "Learns a linear boundary one row at a time — quick, for two-answer targets.",
    intermediate:
      "A linear model fit by stochastic gradient descent, one row at a time (two classes only).",
    advanced: "SGD: linear classifier fit by online stochastic gradient descent; binary targets only.",
  },
  "Voted perceptron": {
    beginner: "A simple linear learner that votes across all the guesses it made while training.",
    intermediate:
      "A perceptron that keeps every weight vector seen during training and votes across them.",
    advanced:
      "VotedPerceptron: the voted-perceptron algorithm, aggregating survival-weighted intermediate hypotheses.",
  },

  // Bayesian
  "Naive Bayes": {
    beginner: "Combines the odds from each column, treating them as independent clues.",
    intermediate:
      "Applies Bayes' rule assuming the columns are conditionally independent given the class.",
    advanced:
      "NaiveBayes: class-conditional independence with per-feature likelihood estimates via Bayes' theorem.",
  },
  "Bayesian network": {
    beginner: "Weighs the odds from each column while modelling how those columns depend on each other.",
    intermediate:
      "A Bayesian network that learns conditional dependencies between columns, not just independence.",
    advanced:
      "BayesNet: a directed graphical model with a learned structure and conditional probability tables.",
  },
  "Multinomial Naive Bayes": {
    beginner: "A Naive Bayes tuned for count-style columns, combining their odds as independent clues.",
    intermediate:
      "Naive Bayes with a multinomial likelihood, suited to non-negative count features.",
    advanced:
      "NaiveBayesMultinomial: multinomial event model over non-negative feature counts; frequency-based likelihoods.",
  },

  // Neighbour-based
  "k-nearest neighbours": {
    beginner: "Predicts by finding the most similar past rows and going with their answer.",
    intermediate:
      "Predicts from the k closest training rows by a distance metric (instance-based, no trained model).",
    advanced: "IBk: lazy k-NN with distance-weighted voting over the k nearest training instances.",
  },
  "K-star neighbours": {
    beginner: "Predicts from similar past rows, with a more flexible sense of what 'similar' means.",
    intermediate:
      "An instance-based learner using an entropy-based distance instead of plain Euclidean.",
    advanced: "KStar: instance-based learner with an entropic (transformation-probability) distance.",
  },
  "Locally weighted learning": {
    beginner: "Builds a small model around each row's nearest neighbours at prediction time.",
    intermediate:
      "Fits a locally weighted model around each query point using its neighbours' weights.",
    advanced: "LWL: locally weighted learning — a distance-weighted base model fit per query instance.",
  },

  // Trees
  "Decision tree": {
    beginner: "A single tree of if/then rules whose decisions can be read directly.",
    intermediate:
      "A decision tree (J48/M5P) that splits on the most informative columns and prunes back.",
    advanced: "J48/M5P: C4.5-style tree with information-gain splits and subtree-raising pruning.",
  },
  "Random tree": {
    beginner: "A single decision tree grown from a random subset of the columns.",
    intermediate: "A decision tree that considers a random subset of columns at each split.",
    advanced: "RandomTree: an unpruned tree choosing splits from K randomly-sampled attributes.",
  },
  "Fast tree": {
    beginner: "A quick, lightweight decision tree of if/then rules.",
    intermediate: "A fast decision tree using reduced-error pruning (REPTree).",
    advanced: "REPTree: information-gain/variance tree with reduced-error pruning over a hold-out fold.",
  },
  "Logistic model tree": {
    beginner: "A decision tree with small linear models at its leaves — accurate, slower to build.",
    intermediate: "A decision tree whose leaves hold logistic-regression models rather than a single class.",
    advanced: "LMT: logistic model tree — LogitBoost-fitted logistic models at the leaves of a C4.5 tree.",
  },
  "Decision stump": {
    beginner: "The simplest possible tree: one yes/no question and an answer.",
    intermediate: "A one-level decision tree — a single split — usually used as a boosting base learner.",
    advanced: "DecisionStump: a depth-1 tree; the canonical weak learner for boosting.",
  },
  "Streaming tree (Hoeffding)": {
    beginner: "A decision tree designed to learn from data one row at a time.",
    intermediate:
      "An incremental decision tree that decides splits using a statistical (Hoeffding) bound.",
    advanced: "HoeffdingTree: incremental VFDT using the Hoeffding bound to commit splits from streamed data.",
  },

  // Ensembles
  "Random forest": {
    beginner: "A team of decision trees that each vote, and the majority answer wins.",
    intermediate:
      "An ensemble of decision trees, each grown on a random sample of rows and columns, whose votes are combined.",
    advanced: "RandomForest: bagged decision trees with per-split feature subsampling for variance reduction.",
  },
  "Boosted trees": {
    beginner: "A chain of small trees, each trained to fix the mistakes of the ones before it.",
    intermediate: "Boosting that reweights the hard rows each round and combines the resulting trees.",
    advanced: "AdaBoostM1 / AdditiveRegression: forward-stagewise boosting reweighting residual errors.",
  },
  "Bagged trees": {
    beginner: "Many trees trained on random samples of the data, then averaged together.",
    intermediate: "Bagging: trees fit on bootstrap resamples of the rows, then averaged.",
    advanced: "Bagging: bootstrap aggregation over a tree base learner; variance reduction by averaging.",
  },
  "Boosted stumps (LogitBoost)": {
    beginner: "A chain of one-question trees, each trained to fix the mistakes of the ones before it.",
    intermediate: "Boosting of one-split trees that fits the log-odds stagewise (LogitBoost).",
    advanced: "LogitBoost: additive logistic regression via stagewise least-squares fits over decision stumps.",
  },
  "Random committee": {
    beginner: "Several random trees built from different random starts, averaged into one answer.",
    intermediate: "An ensemble of randomised base learners built from different seeds and averaged.",
    advanced: "RandomCommittee: averages randomisable base classifiers each built with a different seed.",
  },
  "Random subspaces": {
    beginner: "Trees each built on a random subset of the columns, then averaged together.",
    intermediate: "An ensemble where each base learner sees a random subset of the columns.",
    advanced: "RandomSubSpace: random-subspace method — base learners on random attribute subsets, averaged.",
  },

  // Rules & tables
  "Rule learner": {
    beginner: "Learns a short list of if-then rules you can read from top to bottom.",
    intermediate:
      "Learns an ordered rule set by repeated grow-and-prune (RIPPER / M5Rules).",
    advanced: "JRip / M5Rules: RIPPER-style propositional rule induction with incremental reduced-error pruning.",
  },
  "One rule": {
    beginner: "The simplest model there is: a single rule based on one column.",
    intermediate: "A one-level rule that predicts using only the single most predictive column.",
    advanced: "OneR / SimpleLinearRegression: a single-attribute rule/model — the strongest one-column predictor.",
  },
  "Decision table": {
    beginner: "Looks up the closest matching rows in a table of past examples.",
    intermediate: "A decision table of feature combinations with a nearest-match lookup default.",
    advanced: "DecisionTable: a wrapper-selected feature-subset lookup table with a majority default rule.",
  },
  "Rule list (PART)": {
    beginner: "Turns partial decision trees into a plain, readable list of if-then rules.",
    intermediate: "Builds an ordered rule list by repeatedly extracting the best rule from a partial C4.5 tree.",
    advanced: "PART: separate-and-conquer rule list, each rule read from the best leaf of a partial C4.5 tree.",
  },
};

/** Per-tier fallback for a label not in MODEL_BLURBS (e.g. a raw model_id). */
const GENERIC_BLURB: Record<MlExpertise, string> = {
  beginner: "The pattern-finder that scored highest of the candidates the system tried.",
  intermediate: "The candidate model that scored highest on the held-out rows.",
  advanced: "The top-ranked candidate by the primary metric on the hold-out split.",
};

/**
 * One-line description of the winning model in the register of the user's ML-expertise
 * tier, keyed off its exact participant-facing label (see MODEL_BLURBS). Mirrors the
 * reviewCopy(tier, …) contract. Name-matched, never LLM.
 */
export function modelFamilyBlurb(
  tier: MlExpertise,
  modelName: string,
  candidateCount: number,
): string {
  const what = MODEL_BLURBS[modelName]?.[tier] ?? GENERIC_BLURB[tier];
  return `${what} It scored highest of the ${candidateCount} candidates on rows it never saw during training.`;
}

/** Ordinal words for the first several folds; falls back to "fold N". */
const FOLD_ORDINALS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
];

/**
 * Tier-varied explanation for a single fold tick on the CV fold-spread strip
 * (reviewVisuals.tsx). Says what the line represents *and* echoes that fold's own
 * score, in the reader's register: beginner = plain "practice test" analogy,
 * intermediate = names cross-validation, advanced = the fold as a held-out
 * partition. `foldIndex` is 0-based; `score` is already formatted (e.g. "0.901").
 */
export function foldTickCopy(
  tier: MlExpertise,
  foldIndex: number,
  score: string,
  metricName: string,
): string {
  const ordinal = FOLD_ORDINALS[foldIndex] ?? `fold ${foldIndex + 1}`;
  const n = foldIndex + 1;
  if (tier === "advanced") {
    return `Fold ${n}: ${metricName} = ${score} on the held-out partition. Each tick is one fold's hold-out score. Their spread shows how much the estimate varies across resamples.`;
  }
  if (tier === "intermediate") {
    return `This is the ${ordinal} of the cross-validation folds. The run held out part ${n} of the data, trained on the rest, and scored ${score} ${metricName} on the held-out part.`;
  }
  return `This line is the ${ordinal} practice test. The model trained on the rest of your data, then scored ${score} ${metricName} on a slice it had never seen.`;
}

/**
 * Tier-varied explanation for the accent mean marker on the fold-spread strip:
 * the average across every fold, i.e. the headline CV score.
 */
export function foldMeanCopy(tier: MlExpertise, score: string, metricName: string): string {
  if (tier === "advanced") {
    return `Mean ${metricName} = ${score} across the folds. This is the cross-validated point estimate the ticks vary around.`;
  }
  if (tier === "intermediate") {
    return `The average ${metricName} across all the folds is ${score}. This is the headline cross-validation score.`;
  }
  return `The average of all the practice tests is ${score} ${metricName}. This is the model's typical score on data it had not seen.`;
}

/**
 * Lede for the §05 "what the model paid attention to" card, in the reader's register.
 * Classification names the focus class + its overall rate; regression names the target's
 * overall mean. All facts are interpolated from the verified report — never hard-coded.
 */
export function attentionIntro(
  tier: MlExpertise,
  opts:
    | { taskType: "classification"; focusLabel: string | null; basePct: number | null }
    | { taskType: "regression"; targetName: string | null; targetMean: string | null },
): string {
  if (opts.taskType === "regression") {
    const centre =
      opts.targetMean != null
        ? `the average ${opts.targetName ?? "value"} is ${opts.targetMean}`
        : "these are the columns that move the prediction most";
    if (tier === "advanced") {
      return `Ranked by variance explained. For each column, ${centre}; open one to see how each range shifts the predicted target from that mean.`;
    }
    if (tier === "intermediate") {
      return `Across all rows, ${centre}. These columns are how the model works out who sits above or below it — open one to see which way each range pushes the prediction.`;
    }
    return `Across all rows, ${centre}. These columns are how the model works out who pays more or less. Tap one to see which way it pushes predictions.`;
  }
  const focus = opts.focusLabel ? `“${opts.focusLabel}”` : "the answer";
  const share =
    opts.basePct != null ? `About ${opts.basePct}% of rows are ${focus}. ` : "";
  if (tier === "advanced") {
    return `Ranked by InfoGain. ${share}Open a column to see each range's ${focus} rate against the base rate.`;
  }
  if (tier === "intermediate") {
    return `${share}These columns are how the model tells them apart. Open one to see each range's ${focus} rate against the overall rate.`;
  }
  return `${share}These columns are how the model finds them. Tap one to see which way it pushes predictions.`;
}

/**
 * The strongest-range facts for a §05 feature, used to make the detail sentence concrete.
 * `class` = classification (a bin's `classLabel` rate `ratePct`); `target` = regression (a
 * bin's `mean`, `higher` = above the overall mean). `rangeLabel` is the bin's human label
 * (e.g. "Over 4 min" or a category value). Values are pre-formatted / rounded by the caller
 * so they match the bars exactly.
 */
export type AttentionHighlight =
  | { kind: "class"; classLabel: string; rangeLabel: string; ratePct: number }
  | { kind: "target"; rangeLabel: string; mean: string; higher: boolean };

/**
 * The one-line detail sentence under an opened §05 feature, in the reader's register. When
 * `highlight` is given it names the single strongest range and its real rate/mean against
 * the overall baseline — the concrete takeaway, no LLM. `highlight` is null (empty bins /
 * missing rate/mean data) → the abstract fallback that just frames what the ranges mean.
 */
export function attentionFeatureCopy(
  tier: MlExpertise,
  attribute: string,
  highlight: AttentionHighlight | null,
): string {
  const col = `\`${attribute}\``;

  if (highlight?.kind === "class") {
    const { classLabel: c, rangeLabel: L, ratePct: r } = highlight;
    if (tier === "advanced") {
      return `${col}: the “${c}” rate peaks at “${L}” (${r}%).`;
    }
    if (tier === "intermediate") {
      return `${col} separates “${c}” best at “${L}”: ${r}% there.`;
    }
    return `Rows where ${col} is “${L}” are the most likely to be “${c}” (${r}%).`;
  }

  if (highlight?.kind === "target") {
    const { rangeLabel: L, mean: m, higher } = highlight;
    const dir = higher ? "highest" : "lowest";
    if (tier === "advanced") {
      return `${col}: the target mean is furthest from overall at “${L}” (${m}).`;
    }
    if (tier === "intermediate") {
      return `${col}'s average is ${dir} at “${L}” (about ${m}).`;
    }
    return `Rows where ${col} is “${L}” have the ${dir} average (about ${m}).`;
  }

  // No highlight (empty bins / missing data): frame what the ranges mean, without numbers.
  if (tier === "advanced") {
    return `${col}: how each range's outcome compares.`;
  }
  return `How the outcome changes across ${col}'s ranges.`;
}

/**
 * The header-row label over the §05 importance bar + score column, in the reader's
 * register. Left of it a fixed "Column" heading names the name column; this is the
 * right-side label for the bar+score area (the bar is a visual encoding of the same
 * score, so it shares one heading). Beginner/intermediate read the same for both tasks;
 * only advanced names the underlying statistic (InfoGain vs η²).
 */
export function attentionHeaderCopy(
  tier: MlExpertise,
  taskType: "classification" | "regression",
): string {
  if (tier === "advanced") {
    return taskType === "regression" ? "Variance explained" : "Information gain";
  }
  if (tier === "intermediate") {
    return "Signal strength";
  }
  return "How strongly it signals the outcome";
}

/**
 * The §05 score-popover body: how that column's ranking number is computed, in the
 * reader's register. Deterministic, no LLM. For beginner classification the two class
 * labels are substituted for the generic "yes"/"no" when exactly two exist; otherwise a
 * label-free phrasing is used. `classLabels` is ignored for the other tiers/tasks.
 */
export function attentionScoreExplanation(
  tier: MlExpertise,
  taskType: "classification" | "regression",
  classLabels?: string[] | null,
): string {
  if (taskType === "classification") {
    if (tier === "advanced") {
      return "InfoGain merit (weka InfoGainAttributeEval): the reduction in class entropy given this attribute, in bits — H(class) − H(class | attribute). Numeric attributes are MDL-discretised first. Ranked model-agnostically over the training columns; not derived from the trained model's internals.";
    }
    if (tier === "intermediate") {
      return "Information gain: how much uncertainty about the outcome disappears once you know this column's value. 0 means the column tells you nothing; higher means its ranges separate the classes more cleanly. Scores are comparable across columns in this run, not across datasets.";
    }
    // Beginner: name the two actual outcomes when the run is binary.
    const labels = classLabels ?? [];
    const cue =
      labels.length === 2
        ? `If the “${labels[0]}” and “${labels[1]}” rows look very different in this column, the score is high; if they look the same, it's near 0.`
        : "If rows with different outcomes look very different in this column, the score is high; if they look the same, it's near 0.";
    return `This score measures how much knowing this column narrows down the answer. ${cue} It compares columns within this dataset — there's no fixed “good” value.`;
  }
  if (tier === "advanced") {
    return "Between-group sum of squares over total sum of squares (η²) after binning this column: SS_between / SS_total on the target. Computed from the data directly, not from the fitted model, so it's a model-agnostic univariate signal — it won't reflect interactions.";
  }
  if (tier === "intermediate") {
    return "The share of the target's spread explained by grouping rows on this column's ranges: how far the group averages pull apart, relative to the total variation. 0% means every group averages about the same; higher means the column separates high from low targets.";
  }
  return "This score is how much of the target's ups and downs line up with this column. A higher share means groups of rows with similar values here also tend to have similar targets — the more this column tells the model.";
}

/**
 * The one-line footer under the §05 bins, explaining what each bar encodes. Classification
 * reads the bar as the percentage of that range's rows in the shown class; regression reads
 * it as the range's average against the overall. Deterministic and register-agnostic.
 */
export function attentionBinFootnote(
  taskType: "classification" | "regression",
  focusClass: string | null,
): string {
  if (taskType === "regression") {
    return "Each bar shows how far that range's average sits from the overall average.";
  }
  const c = focusClass ? `“${focusClass}”` : "the outcome";
  return `The bar shows the percentage of rows in each range that are ${c}.`;
}

/* ------------------------------------------- leaderboard row (Q1) copy --- */

/** The facts a leaderboard row's prose must state, all pre-derived by the caller. */
export interface RowProseFacts {
  /** Signed improvement over the baseline, already direction-corrected (+ = better). */
  delta: number | null;
  /** Formatted primary metric score, e.g. "0.905". */
  score: string;
  /** Friendly primary metric label via metricLabel(), e.g. "Accuracy". */
  metricName: string;
  /** Minority-class recall — binary classification only. */
  minority: {
    classLabel: string;
    recall: number;
    found: number;
    missed: number;
    actual: number;
  } | null;
  /** Cross-validation spread, when fold data exists. */
  cv: { mean: number; std: number; folds: number } | null;
  isBaseline: boolean;
}

/**
 * A leaderboard row's review prose: a deterministic, number-bearing sentence in the user's
 * register. This REPLACES the LLM verdict paragraph in the row, so the verdict-bearing
 * facts are always in the PROSE and never only in the Layer-3 chips (which beginners see
 * collapsed). Returns "" for the baseline, which keeps its own floor explanation instead.
 *
 * Each clause drops independently: regression runs have no minority recall, a hold-out
 * split has no CV. The direction is carried by the WORDING ("better than" / "worse than"),
 * never by a bare minus sign, so a beginner never has to decode a signed number.
 */
export function rowProse(tier: MlExpertise, f: RowProseFacts): string {
  if (f.isBaseline) return "";
  const parts: string[] = [];

  if (f.delta != null) {
    const amt = Math.abs(f.delta).toFixed(3);
    const better = f.delta >= 0;
    if (tier === "advanced") {
      parts.push(`${f.score} ${f.metricName}, ${better ? "+" : "−"}${amt} vs baseline.`);
    } else if (tier === "intermediate") {
      parts.push(
        `It scores ${f.score} ${f.metricName}, ${amt} ${better ? "above" : "below"} the baseline.`,
      );
    } else {
      parts.push(
        `It gets ${f.score} out of 1, which is ${amt} ${better ? "better" : "worse"} than just guessing.`,
      );
    }
  }

  if (f.minority) {
    const pct = Math.round(f.minority.recall * 100);
    const label = f.minority.classLabel;
    if (tier === "advanced") {
      parts.push(
        `“${label}” recall ${f.minority.recall.toFixed(3)} (${f.minority.found.toLocaleString()}/${f.minority.actual.toLocaleString()}).`,
      );
    } else if (tier === "intermediate") {
      parts.push(
        `Recall on “${label}” is ${pct}% — it finds ${f.minority.found.toLocaleString()} of ${f.minority.actual.toLocaleString()} and misses ${f.minority.missed.toLocaleString()}.`,
      );
    } else {
      parts.push(`It catches about ${pct} of every 100 real “${label}” rows, and misses the rest.`);
    }
  }

  if (f.cv) {
    if (tier === "advanced") {
      parts.push(`CV ${f.cv.mean.toFixed(3)} ± ${f.cv.std.toFixed(3)} over ${f.cv.folds} folds.`);
    } else if (tier === "intermediate") {
      parts.push(
        `Across ${f.cv.folds} cross-validation folds it averaged ${f.cv.mean.toFixed(3)} (sd ${f.cv.std.toFixed(3)}).`,
      );
    } else {
      parts.push(
        `On ${f.cv.folds} separate practice tests it scored about ${f.cv.mean.toFixed(3)} each time.`,
      );
    }
  }

  return parts.join(" ");
}

/** What a row chip measures — picks the gloss vocabulary. */
export type ChipKind = "delta" | "recall" | "cv" | "secondary";

/**
 * Plain-language reading of a chip's value, keyed by the band `reviewMetrics` derived.
 * `secondary` has no entry: context metrics carry no verdict, so glossing them would be
 * inventing a judgement the number doesn't make.
 */
const CHIP_GLOSS: Record<
  ChipKind,
  Record<string, { beginner: string; intermediate: string }>
> = {
  delta: {
    negative: { beginner: "worse than guessing", intermediate: "below baseline" },
    tiny: { beginner: "barely any better", intermediate: "marginal uplift" },
    small: { beginner: "a small win", intermediate: "modest uplift" },
    solid: { beginner: "a clear win", intermediate: "clear uplift" },
  },
  recall: {
    poor: { beginner: "misses about 2 in 3", intermediate: "misses most of them" },
    weak: { beginner: "misses about half", intermediate: "weak recall" },
    fair: { beginner: "catches most", intermediate: "moderate recall" },
    strong: { beginner: "catches nearly all", intermediate: "strong recall" },
  },
  cv: {
    steady: { beginner: "very steady", intermediate: "low variance" },
    some: { beginner: "moves around a little", intermediate: "some variance" },
    shaky: { beginner: "moves around a lot", intermediate: "high variance" },
  },
  secondary: {},
};

/**
 * The gloss line under a row chip's value ("a small win", "misses about 2 in 3").
 * Advanced gets null — the terse register reads the number directly and an interpretive
 * sub-line there is noise. Returning null rather than dropping the chip keeps the
 * SUBSTANCE identical across tiers; only the reading aid varies.
 */
export function chipGloss(tier: MlExpertise, kind: ChipKind, band: string): string | null {
  if (tier === "advanced") return null;
  return CHIP_GLOSS[kind][band]?.[tier] ?? null;
}

/**
 * The winner's leaderboard pill, per verdict status per tier. The `advanced` column
 * reproduces STATUS_LABEL[status].toLowerCase() verbatim, so advanced rendering is
 * byte-identical to the pre-disclosure leaderboard.
 */
export const ROW_STATUS_PILL: Record<ModelCardVerdictStatus, Record<MlExpertise, string>> = {
  recommended: {
    beginner: "best score",
    intermediate: "recommended",
    advanced: "recommended",
  },
  use_with_caution: {
    beginner: "best score, with a catch",
    intermediate: "use with caution",
    advanced: "use with caution",
  },
  needs_review: {
    beginner: "best score, needs a look",
    intermediate: "needs review",
    advanced: "needs review",
  },
  not_recommended: {
    beginner: "best score, but risky",
    intermediate: "not recommended",
    advanced: "not recommended",
  },
  baseline_only: {
    beginner: "the bar to beat",
    intermediate: "floor, not a model",
    advanced: "baseline only",
  },
};

/** Non-winner leaderboard pills, per tier. */
export const ROW_PILL: Record<
  "failed" | "best" | "baseline" | "belowBaseline" | "runnerUp",
  Record<MlExpertise, string>
> = {
  failed: { beginner: "did not finish", intermediate: "failed", advanced: "failed" },
  best: { beginner: "best score", intermediate: "best", advanced: "best" },
  baseline: {
    beginner: "the bar to beat",
    intermediate: "floor, not a model",
    advanced: "baseline",
  },
  belowBaseline: {
    beginner: "below the bar",
    intermediate: "below baseline",
    advanced: "below baseline",
  },
  runnerUp: { beginner: "close second", intermediate: "runner-up", advanced: "runner-up" },
};

/**
 * Beginner Q1 for a classification run, in the "always guessing X" frame. The comparison
 * uses the BASELINE SCORE rather than `majorityPct`: the two are the same quantity in
 * principle, but one is derived from the class distribution and the other is the baseline
 * candidate's actual hold-out score, and they can differ by a fraction of a point. The
 * score is the number the rest of the page shows, so it is the one to quote.
 */
function beginnerGuessIntro(ctx: ReviewCopyContext): string {
  const guess = `always guessing “${ctx.majorityLabel}”`;
  switch (ctx.verdict) {
    case "yes":
      return `Yes. It gets ${ctx.bestDisplay} right, where ${guess} gets ${ctx.baselineDisplay}. A real gain, not a rounding difference.`;
    case "barely":
      return `Barely. It gets ${ctx.bestDisplay} right, where ${guess} gets ${ctx.baselineDisplay}. Too close to call a real improvement.`;
    default:
      return `No. ${guess.charAt(0).toUpperCase()}${guess.slice(1)} gets ${ctx.baselineDisplay} right, and the model gets ${ctx.bestDisplay}. It hasn't earned its place yet.`;
  }
}

/**
 * Beginner Q1 for a regression run, where the score is an error rather than a share of
 * right answers. "Typical miss" carries an rmse/mae honestly without naming the metric.
 */
function beginnerErrorIntro(ctx: ReviewCopyContext): string {
  const guess = "always guessing the average";
  switch (ctx.verdict) {
    case "yes":
      return `Yes. Its typical miss is ${ctx.bestDisplay}, where ${guess} misses by ${ctx.baselineDisplay}. A real gain, not a rounding difference.`;
    case "barely":
      return `Barely. Its typical miss is ${ctx.bestDisplay}, where ${guess} misses by ${ctx.baselineDisplay}. Too close to call a real improvement.`;
    default:
      return `No. Always guessing the average misses by ${ctx.baselineDisplay}, and the model misses by ${ctx.bestDisplay}. It hasn't earned its place yet.`;
  }
}

/**
 * Beginner Q1 for a classification run whose majority class is unknown — reachable when a
 * report carries a confusion matrix but no class distribution. Same verdict, same numbers,
 * but the guess cannot be named, and the regression "typical miss" framing would misread an
 * accuracy as an error. So: the simple guess, unnamed.
 */
function beginnerUnnamedGuessIntro(ctx: ReviewCopyContext): string {
  switch (ctx.verdict) {
    case "yes":
      return `Yes. It gets ${ctx.bestDisplay} right, where the simple guess gets ${ctx.baselineDisplay}. A real gain, not a rounding difference.`;
    case "barely":
      return `Barely. It gets ${ctx.bestDisplay} right, where the simple guess gets ${ctx.baselineDisplay}. Too close to call a real improvement.`;
    default:
      return `No. The simple guess gets ${ctx.baselineDisplay} right, and the model gets ${ctx.bestDisplay}. It hasn't earned its place yet.`;
  }
}

/**
 * Beginner Q3 for a classification run. The question asked is "what does it usually get
 * wrong?", so the sentence has to NAME the mistake — an earlier version described the chart
 * ("every prediction lands in one of the buckets below") and left the reader to derive the
 * answer from a matrix, which is the one thing a beginner cannot yet do.
 *
 * The minority class is the answer whenever we know it: on an imbalanced run it is where
 * essentially all the error concentrates, and the per-class table below confirms it. Without
 * it we cannot say WHAT it gets wrong, only where to look, so the fallback stays descriptive
 * — but points at the red cells as the mistakes rather than explaining the layout.
 */
function beginnerMistakesIntro(ctx: ReviewCopyContext): string {
  if (ctx.minorityLabel && ctx.minorityMissedPct != null) {
    return `Mostly it misses “${ctx.minorityLabel}” — of all the real “${ctx.minorityLabel}” rows, it gets ${ctx.minorityMissedPct}% wrong. The red cells below are those mistakes.`;
  }
  if (ctx.minorityLabel) {
    return `Its mistakes cluster on the rare “${ctx.minorityLabel}” rows — the ones it has seen least of. The red cells below are those mistakes.`;
  }
  return "The red cells below are its mistakes — each one is a row it put in the wrong group.";
}

/**
 * Q2's closing reference clause, keyed on the user's self-reported familiarity with this
 * dataset. This is the ONE place in the review copy where a second axis joins tier, and it
 * is deliberately additive: the clause supplies a reference point the reader may lack, and
 * never restates, qualifies, or softens the verdict sentence it follows.
 *
 * The asymmetry is the point. Someone who knows the data can judge whether a swing of this
 * size matters for their use — so the clause hands that judgement back rather than
 * pre-empting it. Someone who does not know the data has no way to tell an ordinary swing
 * from an alarming one — so the clause supplies the missing yardstick. Since familiarity is
 * a single self-report (not an assessment), it may adjust framing only: two users with the
 * same run must read the same verdict word.
 *
 * Register-agnostic, like `attentionBinFootnote` — the clause is a short aside and reads
 * the same in every tier, so glossing it three ways would be variation for its own sake.
 */
const FAMILIARITY_CLAUSE: Record<OverallFamiliarity, string> = {
  familiar:
    "You know this data better than I do. If a swing that size would matter for your use, that is the number to weigh.",
  somewhat_familiar:
    "Whether a swing that size matters is a judgement about your data, not about the model.",
  unfamiliar:
    "A swing of this size is common and not a red flag on its own; it is the range to quote, not the single number.",
};

/**
 * The verdict clause for Q2, per tier. Structured as one function over the band rather than
 * three tier-local ternaries because all three registers answer the SAME four states, and
 * splitting them across the tier blocks below would let those states drift apart.
 *
 * "unknown" is not a hedge — it is the honest read when `gap` is absent (a run predating the
 * per-fold resubstitution pass, or a percentage-split run with no folds). It falls back to
 * describing the method, which is exactly what this section said before it had a verdict.
 */
function generalizesIntro(tier: MlExpertise, ctx: ReviewCopyContext): string {
  const metric = ctx.cvMetricInline ?? "score";
  const range = ctx.cvRangeDisplay;
  const foldCount = ctx.folds ? `${ctx.folds} times` : "several times";

  if (tier === "advanced") {
    switch (ctx.generalizes) {
      case "yes":
        return `Yes — train-vs-CV ${metric} gap is within tolerance and fold variance is low, so the held-out estimate is stable.`;
      case "mostly":
        return `Qualified yes — no material train-vs-CV gap, but ${metric} varies across folds${range ? `, spanning ${range}` : ""}. Treat that interval, not the point estimate, as the expected range.`;
      case "no":
        return `No — it scores materially higher on its training partitions than on held-out ones. That gap is memorisation, and the reported figure overstates deployed performance.`;
      default:
        return "Fold-level results below. No temporal or external-dataset validation has been run.";
    }
  }

  if (tier === "intermediate") {
    switch (ctx.generalizes) {
      case "yes":
        return `Yes. Cross-validated ${metric} closely tracks its training-set score, and the folds agree with each other — it is learning general patterns, not memorising.`;
      case "mostly":
        return `Mostly. It is not memorising, but cross-validated ${metric} moves between folds${range ? `, spanning ${range}` : ""} — read that range as the honest estimate rather than the headline figure.`;
      case "no":
        return `No. It scores noticeably better on the rows it trained on than on held-out rows — a sign it has memorised part of the training set, so expect it to underperform in production.`;
      default:
        return ctx.folds
          ? `${ctx.folds}-fold cross-validation: the data is split into ${ctx.folds} slices, and the model is trained on ${ctx.folds - 1} and tested on the last one, ${foldCount} over.`
          : "Cross-validation: the model is repeatedly re-trained and graded only on rows it never saw.";
    }
  }

  // Beginner. Never names the metric or the technique — "rows it had never seen" carries
  // the whole idea of held-out testing without asking the reader to hold "fold" or "sd".
  switch (ctx.generalizes) {
    case "yes":
      return `Yes. It did about as well on rows it had never seen as on the ones it learned from, and that held up every time it was re-tested.`;
    case "mostly":
      return `Mostly. It is not just memorising, but its score moved around depending on which rows it was tested on${range ? `, landing between ${range}` : ""}.`;
    case "no":
      return `Not reliably. It does noticeably better on rows it has already seen than on new ones, which means it has memorised part of its training data. Expect it to do worse in real use than the score on this page suggests.`;
    default:
      return `A model can just memorise its training rows. To check, it was re-trained ${foldCount}, each time graded only on rows it had never seen.`;
  }
}

/**
 * Q2's full intro: verdict, then the familiarity reference clause when there is one.
 *
 * The clause is dropped entirely — not replaced with a neutral variant — when familiarity is
 * unanswered or has not loaded yet. A run reached without the Upload/Explore familiarity
 * modal has no answer to key on, and inventing a middle one would put words in the reader's
 * mouth. It is also omitted for "unknown", where the sentence describes the method rather
 * than reporting a swing, so there is no finding for the clause to give a reference point for.
 */
function q2Intro(tier: MlExpertise, ctx: ReviewCopyContext): string {
  const verdict = generalizesIntro(tier, ctx);
  if (!ctx.familiarity || ctx.generalizes === "unknown") return verdict;
  return `${verdict} ${FAMILIARITY_CLAUSE[ctx.familiarity]}`;
}

export function reviewCopy(tier: MlExpertise, ctx: ReviewCopyContext): ReviewCopy {
  const cls = ctx.taskType === "classification";

  // Q1 leads with the verdict rather than setting up the comparison and leaving the reader
  // to resolve it. The scores come in pre-formatted for the register (see `bestDisplay`),
  // so the wording below never has to know whether it is printing a percentage.
  const best = ctx.bestDisplay;
  const base = ctx.baselineDisplay;
  // On an error metric the improvement is a NEGATIVE delta, so the direction is stated
  // beside it — an unglossed "-0.900" reads as a loss to anyone scanning.
  const upliftPhrase = ctx.lowerIsBetter
    ? `uplift ${ctx.uplift} (lower is better)`
    : `uplift ${ctx.uplift}`;

  if (tier === "advanced") {
    return {
      q1: {
        title: "Does the model provide meaningful uplift over the baseline?",
        intro:
          ctx.verdict === "yes"
            ? `Yes: ${best} vs ${base} ${ctx.metricInline}, ${upliftPhrase} across ${ctx.candidateCount} candidates on the same hold-out.`
            : ctx.verdict === "barely"
              ? // Not "within fold variance" — cvVariation is deliberately not read here (its
                // metric is fixed to accuracy/rmse regardless of the plan), so naming a
                // computed statistic would overstate what this threshold checked.
                `Marginal: ${best} vs ${base} ${ctx.metricInline}, ${upliftPhrase} across ${ctx.candidateCount} candidates — within the margin a different split would move it.`
              : `No: ${best} vs ${base} ${ctx.metricInline}, ${upliftPhrase} across ${ctx.candidateCount} candidates on the same hold-out.`,
      },
      q2: {
        title: "Does the model generalize reliably?",
        intro: q2Intro("advanced", ctx),
      },
      q3: {
        title: "What are the model's dominant failure modes?",
        intro: cls
          ? "Error structure on the hold-out set at the default decision threshold."
          : "Residual structure on the hold-out set.",
      },
      q4: {
        title: "Is performance robust across relevant slices?",
        intro: cls
          ? "Only class-level slicing is available. Segment-level slices have not been evaluated — a gap worth noting before deployment."
          : "Segment-level slices have not been evaluated — a gap worth noting before deployment.",
      },
      q5: {
        title: "Are the learned relationships valid?",
        intro:
          "InfoGain ranking over the training columns. Flagged columns are possible target leakage — verify they exist at prediction time.",
      },
      q6: {
        title: "Is the model deployment-ready?",
        intro:
          "Weigh discrimination, error trade-offs, and any unresolved flags before treating this as a release rather than a candidate.",
      },
    };
  }

  if (tier === "intermediate") {
    return {
      q1: {
        title: "Does the model outperform the baseline?",
        intro:
          ctx.verdict === "yes"
            ? `Yes — ${best} ${ctx.metricInline} against the baseline's ${base}.${ctx.lowerIsBetter ? " Lower is better here." : ""}`
            : ctx.verdict === "barely"
              ? `Marginally — ${best} ${ctx.metricInline} against the baseline's ${base}. The gap is inside the noise you'd expect from a different split.`
              : `No — ${best} ${ctx.metricInline} against the baseline's ${base}. The model does not clear the floor.`,
      },
      q2: {
        title: "How well does it generalize?",
        intro: q2Intro("intermediate", ctx),
      },
      q3: {
        title: "What errors does the model make?",
        intro: cls
          ? "The confusion matrix on the hold-out set — off-diagonal cells are its mistakes."
          : "Actual vs predicted on the hold-out set — distance from the diagonal is its error.",
      },
      q4: {
        title: "Is performance consistent across the data?",
        intro: cls
          ? "Class balance shapes how these scores should be read, alongside the run's known limitations."
          : "The run's known limitations, and where the data gives the model least to work with.",
      },
      q5: {
        title: "Which features influence the predictions?",
        intro:
          "Information gain per column. Flagged features may be leakage — check they exist at prediction time.",
      },
      q6: {
        title: "Is the model suitable for the task?",
        intro: "Weigh the error trade-off against your use.",
      },
    };
  }

  // Beginner (default register — anything unrecognised reads as beginner).
  return {
    q1: {
      title: "Is this better than a simple guess?",
      // Three framings, not two: naming the guess needs the majority label, but a
      // classification run that lacks one still must not borrow regression's "typical
      // miss" — that would read an accuracy as an error.
      intro: !cls
        ? beginnerErrorIntro(ctx)
        : ctx.majorityLabel
          ? beginnerGuessIntro(ctx)
          : beginnerUnnamedGuessIntro(ctx),
    },
    q2: {
      title: "Will it work on new data?",
      intro: q2Intro("beginner", ctx),
    },
    q3: {
      title: "What does it usually get wrong?",
      intro: cls
        ? beginnerMistakesIntro(ctx)
        : "It misses by more the further a case sits from the ordinary — the dots below drift off the line at the extremes.",
    },
    q4: {
      title: "Where does it struggle?",
      intro:
        cls && ctx.minorityLabel
          ? `Models struggle where they have the least to learn from. Here, that is the rare “${ctx.minorityLabel}” group.`
          : "Models struggle where they have the least to learn from. Here is what to keep in mind.",
    },
    q5: {
      title: "What is it learning from?",
      intro:
        "These are the columns the model pays most attention to. They should make sense for your problem — and be available when you predict.",
    },
    q6: {
      title: "Should you use this model?",
      intro: "It depends on which mistakes you can live with. Here is the honest read.",
    },
  };
}
