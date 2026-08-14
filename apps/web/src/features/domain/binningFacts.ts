/**
 * Pure computations behind the column modal's "Your data" strip.
 *
 * Every function here answers one question about the user's real column, from the
 * histogram bins plus the WEKA attribute summary. Nothing fetches, nothing renders — so
 * each claim the modal makes is independently checkable in a unit test.
 *
 * The governing rule is epistemic: a boundary is either **exact** (we can compute it
 * ourselves and WEKA will reproduce it) or an **estimate** (WEKA decides at train time).
 * Nothing here may present an estimate as a fact. The binned cast's preview applies that
 * rule per strategy in `binPreview.ts`.
 *
 * Verified against WEKA's own source
 * (`weka/filters/unsupervised/attribute/Discretize.java`):
 *  - equal-width cut points are `min + (max-min)/n * k` — reproducible exactly;
 *  - equal-frequency only cuts *between distinct values*, re-targets the bin size after
 *    every cut, and backtracks, so its true boundaries cannot be predicted here. A
 *    tie-heavy column also yields FEWER bins than requested (asked 5, got 3 on a spike
 *    at zero), which is why the copy says "up to N".
 */
import type { HistogramBin } from "@/api/datasets";
import type { AttributeSummary } from "@/api/datasets";

/**
 * Fixed resolution of the distribution strip — independent of the user's bin count.
 *
 * 100 is the histogram endpoint's ceiling. The density stripe encodes count as opacity,
 * which has far less dynamic range than bar height, so it needs every cell it can get:
 * one stripe cell per real bin, never interpolated.
 */
export const STRIP_BINS = 100;

/**
 * Clip only when the Tukey fences keep less than this share of the full range.
 *
 * At 0.5, a column whose middle is squashed into under half its own axis gets rescued,
 * while an ordinary spread — where the fences sit modestly inside min/max — is left alone.
 * The failure this guards against is cropping a healthy distribution for no benefit.
 */
const CLIP_TRIGGER = 0.5;

/** The visible range of the strip, and whether it hides anything. */
export interface ClipRange {
  lo: number;
  hi: number;
  /** True when the range is narrower than the column's real min–max. */
  clipped: boolean;
}

/**
 * The range the distribution strip should render, clipped to the Tukey fences.
 *
 * A single extreme value makes equal-width bins over the full min–max crush the entire
 * distribution into the first bin or two — measured on a realistic skewed column, only 7
 * of 100 bins carried anything. That is survivable for bars (a 1px tall bar is still
 * visible) but fatal for a density stripe, where a pale cell is indistinguishable from an
 * empty one. So the strip asks WEKA to bin over the fenced range instead, and labels the
 * excluded tail rather than hiding it.
 *
 * Uses the standard Tukey fences (`q1 - 1.5*IQR`, `q3 + 1.5*IQR`) — the same rule behind
 * the summary's existing `outlierCount` — bounded by the real min/max, so the range is
 * never wider than the data. Returns `clipped: false` when the fences reach both ends (a
 * well-behaved column is shown in full), and `null` when the quartiles are missing, so
 * the caller falls back to the unclipped render rather than inventing a range.
 */
export function clipRange(summary: AttributeSummary | undefined): ClipRange | null {
  const n = summary?.numeric;
  const { q1, q3, min, max } = n ?? {};
  if (
    typeof q1 !== "number" ||
    typeof q3 !== "number" ||
    typeof min !== "number" ||
    typeof max !== "number" ||
    max <= min
  ) {
    return null;
  }
  const iqr = q3 - q1;
  // A degenerate IQR (more than half the rows on one value) gives no usable fence.
  if (!(iqr > 0)) return null;

  const lo = Math.max(min, q1 - 1.5 * iqr);
  const hi = Math.min(max, q3 + 1.5 * iqr);
  // Guard against a fenced range that collapsed to nothing.
  if (!(hi > lo)) return null;

  // Clip only when it actually buys legibility. The fence sits inside the data on almost
  // every column — including well-behaved ones — so "fence < max" is NOT reason enough:
  // acting on it would crop a healthy distribution for no gain. The stripe only needs
  // rescuing when the tail is long enough to squash everything else, so require the
  // fenced range to be a small fraction of the full one.
  const fullSpan = max - min;
  const keptSpan = hi - lo;
  if (keptSpan >= fullSpan * CLIP_TRIGGER) return { lo: min, hi: max, clipped: false };

  return { lo, hi, clipped: true };
}

function totalCount(bins: HistogramBin[]): number {
  return bins.reduce((sum, b) => sum + (b.count ?? 0), 0);
}

/**
 * The equal-width boundaries, EXACT: `min + (max-min)/n * k`.
 *
 * Taken from the summary's own min/max rather than the histogram's bin edges — the
 * histogram is itself equal-width binned server-side, so its edges are a rounded view of
 * the same numbers and would drift from what WEKA computes.
 */
export function equalWidthBoundaries(
  summary: AttributeSummary | undefined,
  n: number,
): { positions: number[]; values: number[] } {
  const min = summary?.numeric?.min;
  const max = summary?.numeric?.max;
  if (typeof min !== "number" || typeof max !== "number" || max <= min || n < 2) {
    return { positions: [], values: [] };
  }
  const positions: number[] = [];
  const values: number[] = [];
  for (let k = 1; k < n; k++) {
    positions.push(k / n);
    values.push(min + ((max - min) / n) * k);
  }
  return { positions, values };
}

/**
 * Is the column skewed enough to describe its shape to the user?
 *
 * `(mean - median) / stdDev` — positive for a right tail, negative for a left one.
 * Gating the sentence on the real distribution keeps it from appearing (and being false)
 * on a symmetric column.
 */
export function skewDirection(
  summary: AttributeSummary | undefined,
  threshold = 0.25,
): "right" | "left" | null {
  const mean = summary?.numeric?.mean;
  const median = summary?.numeric?.median;
  const stdDev = summary?.numeric?.stdDev;
  if (
    typeof mean !== "number" ||
    typeof median !== "number" ||
    typeof stdDev !== "number" ||
    stdDev <= 0
  ) {
    return null;
  }
  const score = (mean - median) / stdDev;
  if (score > threshold) return "right";
  if (score < -threshold) return "left";
  return null;
}

/**
 * A value shared by so many rows that WEKA will likely return fewer groups than asked.
 *
 * Equal-frequency binning can only cut *between* distinct values, so a value holding more
 * than one group's worth of rows (1/n) forces an overshoot — the requested count cannot
 * be met. Uses real per-value counts, so the warning can name the value; when the backend
 * didn't supply them (a dataset profiled before `valueCounts` existed) it returns null and
 * the caller simply omits the warning rather than guessing from a range bin.
 */
export function dominantValue(
  summary: AttributeSummary | undefined,
  n: number,
): { value: string; count: number; share: number } | null {
  const counts = valueCountsOf(summary);
  const rows = summary?.count;
  if (!counts || typeof rows !== "number" || rows <= 0 || n < 2) return null;

  let bestValue: string | null = null;
  let bestCount = 0;
  for (const [value, count] of Object.entries(counts)) {
    if (count > bestCount) {
      bestCount = count;
      bestValue = value;
    }
  }
  if (bestValue === null) return null;

  const share = bestCount / rows;
  return share > 1 / n ? { value: bestValue, count: bestCount, share } : null;
}

/**
 * Share of rows falling in the first `k` of `n` equal-width groups.
 *
 * Powers the "about X in 10 rows fall in the first two groups" note — the legitimate way
 * to justify equal-size binning, since it states a true consequence of the user's current
 * choice instead of inventing a reason the system acted on.
 */
export function cumulativeShare(bins: HistogramBin[], fraction: number): number {
  const total = totalCount(bins);
  if (total <= 0 || bins.length === 0) return 0;
  const edge = Math.max(0, Math.min(1, fraction)) * bins.length;
  const whole = Math.floor(edge);

  let cumulative = 0;
  for (let i = 0; i < whole && i < bins.length; i++) cumulative += bins[i].count ?? 0;
  if (whole < bins.length) cumulative += (edge - whole) * (bins[whole].count ?? 0);
  return cumulative / total;
}

/** How many distinct values fall below the merge threshold, and what survives. */
export interface MergeOutcome {
  merged: number;
  distinct: number;
  remaining: number;
  /** True when the counts are a complete picture rather than a capped prefix. */
  exact: boolean;
}

/**
 * The effect of the rare-value merge threshold, computed from real per-value counts.
 *
 * `exact` is false when the backend truncated the value map (a very high-cardinality
 * column) — the merged count is then a lower bound, since unseen tail values are rarer
 * still, and the copy must not claim precision it doesn't have.
 */
export function mergeOutcome(
  summary: AttributeSummary | undefined,
  threshold: number,
): MergeOutcome | null {
  const counts = valueCountsOf(summary);
  const distinct = summary?.distinct;
  if (!counts || typeof distinct !== "number") return null;

  const truncated = summary?.valueCountsTruncated === true;
  let merged = 0;
  for (const count of Object.values(counts)) {
    if (count < threshold) merged++;
  }
  // Values beyond the cap are rarer than every value we can see, so they'd all merge.
  if (truncated) merged += Math.max(0, distinct - Object.keys(counts).length);

  return {
    merged,
    distinct,
    // Merging collapses the rare values into ONE category; nothing merges when merged is 0.
    remaining: merged > 0 ? distinct - merged + 1 : distinct,
    exact: !truncated,
  };
}

/** Per-value frequencies, whichever field the backend supplied them in. */
export function valueCountsOf(
  summary: AttributeSummary | undefined,
): Record<string, number> | null {
  // Numeric columns carry `valueCounts` (added for this preview); nominal columns have
  // always carried `nominalCounts`. Same shape, different provenance.
  const raw = summary?.valueCounts ?? summary?.nominalCounts;
  if (!raw || typeof raw !== "object") return null;
  const entries = Object.entries(raw as Record<string, unknown>).filter(
    (e): e is [string, number] => typeof e[1] === "number",
  );
  return entries.length ? Object.fromEntries(entries) : null;
}

/** Value counts sorted most-frequent-first — the order the categories chart renders in. */
export function sortedValueCounts(
  summary: AttributeSummary | undefined,
): { value: string; count: number }[] {
  const counts = valueCountsOf(summary);
  if (!counts) return [];
  return Object.entries(counts)
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** True when the column carries no information to group (constant, or entirely missing). */
export function isDegenerate(summary: AttributeSummary | undefined): boolean {
  if (!summary) return false;
  const { count, missing, distinct } = summary;
  if (typeof count === "number" && typeof missing === "number" && count > 0 && missing >= count) {
    return true;
  }
  if (distinct === 1) return true;
  const min = summary.numeric?.min;
  const max = summary.numeric?.max;
  return typeof min === "number" && typeof max === "number" && min === max;
}

/** Compact number for user-facing copy: thousands separated, no trailing noise. */
export function formatValue(n: number): string {
  if (!Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  const decimals = abs >= 100 ? 0 : abs >= 1 ? 1 : 2;
  return Number(n.toFixed(decimals)).toLocaleString("en-NZ");
}
