/**
 * Pure derivations over the verified run report for the Run results page — no
 * fetching, no LLM. Per-class metrics come straight from the confusion matrix;
 * the learning-curve read and majority-share are the same deterministic
 * derivations the retired BestModelInfoModal / mockup used.
 */
import type { MlExpertise } from "@/api/auth";
import type { CvVariation, LearningCurvePoint } from "@/api/types";
import { pct } from "@/lib/format";

/**
 * Metrics where a SMALLER value is the better model (regression error metrics). The
 * single frontend source of metric-direction, mirroring the backend
 * `app.agents.metrics.LOWER_IS_BETTER` (which drives the executor's model selection +
 * ranking). Read anywhere the UI compares a score to the baseline or another candidate.
 */
export const LOWER_IS_BETTER = new Set(["rmse", "mae"]);

/** True iff a smaller value of `metric` is the better model. Unknown ids default to
 *  higher-is-better. */
export function lowerIsBetter(metric: string): boolean {
  return LOWER_IS_BETTER.has(metric);
}

/**
 * Human display name per metric id — the single run-feature source of metric labels.
 * MIRRORS the backend `app.agents.metrics.METRIC_LABELS` and the Setup twin
 * `planLabels.METRIC_LABELS` (kept in sync by convention, same as `LOWER_IS_BETTER`
 * above), so the run feature stays decoupled from the setup feature.
 */
export const METRIC_LABELS: Record<string, string> = {
  accuracy: "Accuracy",
  f1: "Weighted F1",
  kappa: "Cohen's kappa",
  rmse: "RMSE",
  mae: "MAE",
  correlation: "Correlation coefficient",
};

/** The friendly label for a metric id (unknown ids fall back to the raw id). */
export function metricLabel(id: string): string {
  return METRIC_LABELS[id] ?? id;
}

/**
 * Mid-sentence forms of the labels above. `METRIC_LABELS` is title-cased for headings and
 * tiles, which reads wrong inside a sentence ("0.905 Accuracy"), but a blanket
 * `.toLowerCase()` would mangle the acronyms into "rmse" and "weighted f1". The only
 * correct answer is a table: the ordinary words lowercase, the initialisms preserved.
 */
export const METRIC_INLINE: Record<string, string> = {
  accuracy: "accuracy",
  f1: "weighted F1",
  kappa: "Cohen's kappa",
  rmse: "RMSE",
  mae: "MAE",
  correlation: "correlation",
};

/** The mid-sentence form of a metric id (unknown ids fall back to the raw id). */
export function metricInline(id: string): string {
  return METRIC_INLINE[id] ?? id;
}

export interface PerClassMetric {
  label: string;
  precision: number;
  recall: number;
  f1: number;
  support: number;
}

/**
 * Precision / recall / F1 / support per class from a confusion matrix whose rows
 * are actual classes and columns predicted classes (WEKA order — same order as
 * `labels`). Zero-denominator cases degrade to 0, never NaN.
 */
export function perClassMetrics(matrix: number[][], labels: string[]): PerClassMetric[] {
  return labels.map((label, i) => {
    const tp = matrix[i]?.[i] ?? 0;
    const support = (matrix[i] ?? []).reduce((sum, v) => sum + v, 0);
    const predicted = matrix.reduce((sum, row) => sum + (row[i] ?? 0), 0);
    const precision = predicted > 0 ? tp / predicted : 0;
    const recall = support > 0 ? tp / support : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    return { label, precision, recall, f1, support };
  });
}

/**
 * One-sentence read of the learning curve (review item 5 — overfitting), ported
 * from BestModelInfoModal. Null when the curve is missing or too short to read.
 */
export function learningCurveRead(
  curve: LearningCurvePoint[] | null | undefined,
  metricName: string,
): string | null {
  if (!curve || curve.length < 2) return null;
  const worse = lowerIsBetter(metricName);
  const first = curve[0].metric;
  const last = curve[curve.length - 1].metric;
  const improving = worse ? last < first : last > first;
  return improving && Math.abs(last - first) >= 0.02
    ? "The learning curve is still rising — more data would likely help."
    : "The learning curve has plateaued — it has about as much data as it can use.";
}

/* --------------------------------------------- leaderboard chip bands --- */

/**
 * Coarse bands for the leaderboard row chips. Each maps a raw value to a band name that
 * `reviewCopy.chipGloss` turns into plain-language wording. Split this way so the
 * thresholds (a numeric judgement) live beside the other derivations, and the wording
 * (a register judgement) lives in the copy module.
 */

/** Band for a signed improvement over the baseline (+ = better, already direction-corrected). */
export function deltaBand(delta: number): "negative" | "tiny" | "small" | "solid" {
  if (delta < 0) return "negative";
  if (delta < 0.01) return "tiny";
  if (delta < 0.05) return "small";
  return "solid";
}

/**
 * Band for a recall in [0,1]. The poor/weak boundary sits at 0.4 so the bands line up with
 * the wording they drive: below it the model misses roughly two rows in three, at or above
 * it roughly half. A 0.37 recall reads as "misses about 2 in 3", which is what it does.
 */
export function recallBand(recall: number): "poor" | "weak" | "fair" | "strong" {
  if (recall < 0.4) return "poor";
  if (recall < 0.55) return "weak";
  if (recall < 0.8) return "fair";
  return "strong";
}

/**
 * Band for cross-validation stability, as the sd RELATIVE to the mean — a raw sd is not
 * comparable across metrics (an sd of 0.5 is tiny for an RMSE in the hundreds and huge
 * for an accuracy). Falls back to the absolute sd when the mean is 0.
 */
export function cvBand(mean: number, std: number): "steady" | "some" | "shaky" {
  const rel = mean !== 0 ? std / Math.abs(mean) : std;
  if (rel < 0.02) return "steady";
  if (rel < 0.08) return "some";
  return "shaky";
}

/* -------------------------------------------------- Q1 verdict + display --- */

/**
 * Metrics that can be shown as a percentage without misstating what they measure: bounded
 * to [0,1] AND a proportion in the ordinary "share of rows got right" sense. Deliberately
 * EXCLUDES kappa and correlation — both are bounded above by 1 but run down to -1, and
 * neither is a proportion: "72% agreement" misstates a chance-corrected kappa. Also
 * excludes rmse/mae, which are unbounded and carry the target's own units. Unknown ids are
 * not percented, the same conservative default `lowerIsBetter` takes.
 */
export const PERCENT_METRICS = new Set(["accuracy", "f1"]);

/** True iff `metric` reads correctly as a percentage. */
export function isPercentMetric(metric: string): boolean {
  return PERCENT_METRICS.has(metric);
}

/** Q1's headline answer: did the model beat the baseline, barely tie it, or fail to clear it. */
export type VerdictBand = "yes" | "barely" | "no";

/**
 * The "barely" cut: a 1% RELATIVE change in the primary metric. Relative for the same
 * reason `cvBand` above is — an absolute 0.002 is nothing next to an accuracy of 0.9 and a
 * real gain next to an RMSE of 0.05. It is deliberately NOT derived from the run's fold
 * variance: `cvVariation.metric` is fixed to accuracy/rmse by the WEKA service regardless
 * of the plan, so on an f1 or kappa run that sd describes a different quantity than the
 * score being judged.
 */
export const MARGINAL_UPLIFT_REL = 0.01;

/**
 * Q1's verdict — direction-aware, so an rmse BELOW the baseline is a "yes". The `barely`
 * check runs FIRST so a hairline LOSS reads "too close to call" rather than a confident
 * "no": at a gap this small the ordering of the two models is not a real finding either
 * way. A zero baseline falls back to an absolute comparison (any movement off a 0.0 floor
 * is real), and non-finite inputs degrade to "no" rather than NaN-comparing their way to a
 * false "yes".
 */
export function verdictBand(best: number, baseline: number, metric: string): VerdictBand {
  if (!Number.isFinite(best) || !Number.isFinite(baseline)) return "no";
  // Signed so positive is always an improvement, whichever way the metric runs.
  const gain = lowerIsBetter(metric) ? baseline - best : best - baseline;
  const rel = baseline !== 0 ? Math.abs(gain) / Math.abs(baseline) : Math.abs(gain);
  if (rel < MARGINAL_UPLIFT_REL) return "barely";
  return gain > 0 ? "yes" : "no";
}

/* ------------------------------------------------ Q2 generalisation band --- */

/**
 * Q2's headline answer: does the model hold up on data it has never seen. `unknown` is a
 * real state, not a failure — runs predating the per-fold resubstitution pass carry a
 * `cvVariation` block without `gap`/`trainMean`, and a percentage-split run has no fold
 * data at all. It must degrade to describing the method rather than asserting a verdict.
 */
export type GeneralizesBand = "yes" | "mostly" | "no" | "unknown";

/**
 * The train-vs-CV gap above which a model is called out as memorising rather than
 * generalising. Deliberately the same 0.05 as the backend's `_OVERFIT_GAP_THRESHOLD` in
 * `model_card_service._computed_overfitting`, which writes the Model Card's prose answer
 * from this same signal: the two render in different places (this on the /run page, that
 * in the per-candidate modal) and must never disagree about the same run. Change both or
 * neither.
 */
export const OVERFIT_GAP_ABS = 0.05;

/**
 * Q2's verdict. Two signals answer two halves of "will it work on new data?", and they are
 * NOT weighted equally:
 *
 * - `gap` (train minus CV, already sign-corrected upstream so positive = better on seen
 *   data) is the memorisation signal, and memorisation is the question actually asked. A
 *   wide gap is the only thing that yields "no".
 * - fold spread, via `cvBand`, says how much the estimate itself moves depending on which
 *   rows were held out. That is a caveat on the number, not a disqualification, so it only
 *   downgrades "yes" to "mostly" — a model can be unstable and still not be memorising.
 *
 * Note these bands are computed over `cv.metric` (accuracy or rmse, fixed by the WEKA
 * service), which on an f1 or kappa run is not the primary metric Q1 judges. That is
 * tolerable here where it is not in `verdictBand` — fold data is the only generalisation
 * evidence the run produces — but the copy consuming this must NAME `cv.metric` rather
 * than implying it is the headline score.
 */
export function generalizesBand(cv: CvVariation | null | undefined): GeneralizesBand {
  if (!cv) return "unknown";
  const { gap, mean, std } = cv;
  // Both the gap and the spread inputs must be real numbers: a missing `gap` (old run) or a
  // NaN mean would otherwise compare its way to a false "yes".
  if (!Number.isFinite(gap) || !Number.isFinite(mean) || !Number.isFinite(std)) return "unknown";
  if ((gap as number) >= OVERFIT_GAP_ABS) return "no";
  return cvBand(mean, std) === "steady" ? "yes" : "mostly";
}

/**
 * The raw `best - baseline` delta at 3dp with an explicit sign, for the advanced Q1 line.
 * NOT direction-corrected: on an error metric the improvement is NEGATIVE, which is why
 * the copy consuming this always states the direction alongside it.
 */
export function signedDelta(best: number, baseline: number): string {
  const delta = best - baseline;
  return `${delta >= 0 ? "+" : "-"}${Math.abs(delta).toFixed(3)}`;
}

/**
 * A primary-metric score in the reader's register: beginners see "90.5%" for the metrics
 * that ARE percentages, everyone else — and every other metric — sees the plain 3dp decimal
 * the hero and leaderboard have always shown. One decimal place, never two: the second digit
 * is precision the hold-out cannot support and reads as false confidence. Taking the tier
 * rather than a caller-computed boolean keeps the "beginner ⇒ percent" rule in one place,
 * so the hero tile and the Q1 sentence below it cannot drift apart.
 */
export function formatScore(value: number, metric: string, tier: MlExpertise): string {
  return tier === "beginner" && isPercentMetric(metric) ? pct(value, 1) : value.toFixed(3);
}

/** The majority class and its share of rows, from the report's class distribution. */
export function majorityShare(
  distribution: Record<string, number> | null | undefined,
): { label: string; share: number } | null {
  if (!distribution) return null;
  const entries = Object.entries(distribution);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  if (entries.length === 0 || total === 0) return null;
  const [label, count] = entries.reduce((best, cur) => (cur[1] > best[1] ? cur : best));
  return { label, share: count / total };
}
