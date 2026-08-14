/**
 * Pure row-building for the column modal's preview tables — the binned cast's groups and
 * the categories cast's values.
 *
 * Same epistemic contract as `binningFacts.ts`, and it matters more here: a table of
 * right-aligned numerals asserts precision far more strongly than a dashed line does, so
 * every figure must either be a fact or be visibly marked as an estimate.
 *
 * What is knowable, per WEKA's `Discretize.java`:
 *  - **equal-width** — cut points are `min + (max-min)/n*k`, exactly reproducible. Counts
 *    come from WEKA itself (a histogram request with `bins` = the group count over the full
 *    range), so every cell in the table is a verified fact. `estimated: false`.
 *  - **equal-frequency** — WEKA cuts only *between distinct values*, re-targets the bin size
 *    after each cut, and backtracks. Its true boundaries cannot be predicted here, and on
 *    tie-heavy data it returns FEWER bins than requested. Ranges and counts are both
 *    estimates: `estimated: true`, and the UI marks every figure with "≈".
 *  - **supervised / auto (-O)** — WEKA derives the cut points AND the count at train time
 *    from data we don't have. Nothing is knowable, so there is no table at all (the caller
 *    renders explanatory copy instead) and this module returns null.
 *
 * The **categories** cast (`buildValuePreview`) is the easy case by comparison: WEKA reports
 * real per-value counts, and the merge threshold is `MergeInfrequentNominalValues -N`, a
 * plain minimum-rows-to-survive rule we can apply ourselves. Every figure there is a fact.
 * Its one caveat is truncation — see `truncated` on `ValuePreview`.
 */
import type { HistogramBin } from "@/api/datasets";
import type { AttributeSummary } from "@/api/datasets";
import type { BinStrategy } from "@/api/types";

import { equalWidthBoundaries, formatValue, sortedValueCounts } from "./binningFacts";

/** Above this many groups the table collapses its middle rows to stay scannable. */
export const MAX_VISIBLE_ROWS = 10;
/** When collapsed, how many rows stay visible at each end. */
export const COLLAPSE_HEAD = 4;
export const COLLAPSE_TAIL = 3;

export interface BinPreviewRow {
  /** 1-based group number, as shown. */
  index: number;
  /** Inclusive lower edge; null for the open first group. */
  lower: number | null;
  /** Exclusive upper edge; null for the open last group. */
  upper: number | null;
  /** Rows in this group. Exact for equal-width, an estimate otherwise. */
  count: number;
  /** This group's share of all binned rows, 0–1. */
  share: number;
}

export interface BinPreview {
  rows: BinPreviewRow[];
  /**
   * True when the ranges and counts are estimates rather than reproducible facts. Drives
   * the "≈" markers and the caption's wording — never omit it for a `freq` preview.
   */
  estimated: boolean;
  /** Total rows across the groups, for the share denominator and the caption. */
  total: number;
}

/**
 * Build the preview rows, or null when nothing is honestly knowable.
 *
 * `exactCounts` is WEKA's own per-group histogram (one bin per group over the full range),
 * used only for equal-width. When it hasn't arrived yet the function returns null rather
 * than filling in a guess — the caller shows its loading state.
 */
export function buildBinPreview({
  strategy,
  bins,
  summary,
  auto = false,
  exactCounts,
  stripBins,
}: {
  strategy: BinStrategy;
  bins: number;
  summary?: AttributeSummary;
  auto?: boolean;
  /** WEKA's counts for equal-width, one entry per group, in ascending order. */
  exactCounts?: HistogramBin[];
  /** The 100-bin strip histogram, used to estimate equal-frequency counts. */
  stripBins?: HistogramBin[];
}): BinPreview | null {
  // WEKA decides both the cut points and the count at train time — nothing to show.
  if (auto || strategy === "supervised") return null;

  const min = summary?.numeric?.min;
  const max = summary?.numeric?.max;
  if (typeof min !== "number" || typeof max !== "number" || max <= min || bins < 2) return null;

  if (strategy === "width") {
    // Exact edges from WEKA's own formula; exact counts from WEKA itself.
    if (!exactCounts || exactCounts.length === 0) return null;
    const counts = exactCounts.map((b) => b.count ?? 0);
    const total = counts.reduce((s, c) => s + c, 0);
    if (total <= 0) return null;

    const { values } = equalWidthBoundaries(summary, bins);
    const edges = [min, ...values, max];
    const rows: BinPreviewRow[] = counts.map((count, i) => ({
      index: i + 1,
      lower: i === 0 ? null : edges[i],
      upper: i === counts.length - 1 ? null : edges[i + 1],
      count,
      share: count / total,
    }));
    return { rows, estimated: false, total };
  }

  // Equal-frequency: by construction each group holds roughly total/n rows, and the edges
  // are wherever the cumulative count crosses each k/n. Both are estimates — WEKA's real
  // algorithm can't be reproduced here (see the module note).
  const total = (stripBins ?? []).reduce((s, b) => s + (b.count ?? 0), 0);
  if (total <= 0) return null;

  const edges = estimatedQuantileEdges(stripBins ?? [], bins, min, max);
  if (edges.length !== bins + 1) return null;

  const per = total / bins;
  const rows: BinPreviewRow[] = Array.from({ length: bins }, (_, i) => ({
    index: i + 1,
    lower: i === 0 ? null : edges[i],
    upper: i === bins - 1 ? null : edges[i + 1],
    count: Math.round(per),
    share: 1 / bins,
  }));
  return { rows, estimated: true, total };
}

/**
 * Value positions where the cumulative row count crosses each k/n — the equal-frequency
 * edges, as an estimate. Shares its goal with WEKA's algorithm, not its method.
 */
function estimatedQuantileEdges(
  stripBins: HistogramBin[],
  n: number,
  min: number,
  max: number,
): number[] {
  const total = stripBins.reduce((s, b) => s + (b.count ?? 0), 0);
  if (total <= 0 || stripBins.length === 0) return [];

  const edges: number[] = [min];
  let cumulative = 0;
  let k = 1;

  for (let i = 0; i < stripBins.length && k < n; i++) {
    const count = stripBins[i].count ?? 0;
    const next = cumulative + count;
    // One bin can span several boundaries when it holds a large share of the rows.
    while (k < n && next >= (k / n) * total) {
      const target = (k / n) * total;
      const fraction = count > 0 ? (target - cumulative) / count : 0;
      const lo = stripBins[i].lo ?? min;
      const hi = stripBins[i].hi ?? max;
      edges.push(lo + (hi - lo) * fraction);
      k++;
    }
    cumulative = next;
  }
  // A degenerate column can run out of crossings before n-1 edges; pad so the caller's
  // length check fails cleanly rather than rendering a short table.
  while (edges.length < n) edges.push(max);
  edges.push(max);
  return edges;
}

/**
 * Which row indices to render when the table is collapsed.
 *
 * Returns null when everything fits. Otherwise the head/tail slices and how many are hidden,
 * so the caller can offer "show N more".
 */
export function collapsePlan(
  rowCount: number,
  expanded: boolean,
): { head: number; tail: number; hidden: number } | null {
  if (expanded || rowCount <= MAX_VISIBLE_ROWS) return null;
  const hidden = rowCount - COLLAPSE_HEAD - COLLAPSE_TAIL;
  if (hidden <= 0) return null;
  return { head: COLLAPSE_HEAD, tail: COLLAPSE_TAIL, hidden };
}

/**
 * The human label for one group's range.
 *
 * Open-ended at both extremes, because the first and last groups genuinely extend to the
 * column's min/max — writing those numbers would imply a cut that isn't there.
 */
export function rangeLabel(row: BinPreviewRow, estimated: boolean): string {
  const approx = estimated ? "≈" : "";
  if (row.lower === null && row.upper !== null) {
    return `up to ${approx}${formatValue(row.upper)}`;
  }
  if (row.upper === null && row.lower !== null) {
    return `${approx}${formatValue(row.lower)} and above`;
  }
  if (row.lower === null || row.upper === null) return "all values";
  return `${approx}${formatValue(row.lower)} to ${approx}${formatValue(row.upper)}`;
}

// --- Categories cast -----------------------------------------------------------

export interface ValuePreviewRow {
  /** The category as WEKA will see it. */
  value: string;
  /** Rows carrying this value — WEKA's own count, exact. */
  count: number;
  /** Share of the counted rows, 0–1. */
  share: number;
  /** True when the merge threshold would fold this value into "other". */
  merged: boolean;
}

export interface ValuePreview {
  /** Most frequent first. */
  rows: ValuePreviewRow[];
  /** Rows across the values we can see (the share denominator). */
  total: number;
  /** The column's true distinct-value count, which may exceed `rows.length`. */
  distinct: number;
  /**
   * True when the backend capped the value map (200 most frequent) — the table is then a
   * PREFIX, not the whole list, and the caller must say so. Values beyond the cap are rarer
   * than everything visible, so they'd all merge at any threshold above zero.
   */
  truncated: boolean;
  /** How many values fold into "other", including any hidden by truncation. */
  mergedCount: number;
  /** Rows those merged values account for — a lower bound when `truncated`. */
  mergedRows: number;
}

/**
 * Build the categories cast's value rows, or null when the backend gave us no per-value
 * counts (a dataset profiled before `valueCounts` existed) — in which case the caller shows
 * its unavailable state rather than an empty table.
 *
 * `mergeMin` is WEKA's `-N`: a value survives when its count is >= the threshold, so a value
 * sitting exactly ON the threshold is KEPT. Matches `mergeOutcome` and the filter itself.
 */
export function buildValuePreview({
  summary,
  mergeMin,
}: {
  summary?: AttributeSummary;
  mergeMin: number;
}): ValuePreview | null {
  const counts = sortedValueCounts(summary);
  if (counts.length === 0) return null;

  const total = counts.reduce((s, c) => s + c.count, 0);
  if (total <= 0) return null;

  const truncated = summary?.valueCountsTruncated === true;
  const distinct = typeof summary?.distinct === "number" ? summary.distinct : counts.length;

  const rows: ValuePreviewRow[] = counts.map((c) => ({
    value: c.value,
    count: c.count,
    share: c.count / total,
    merged: mergeMin > 0 && c.count < mergeMin,
  }));

  const visibleMerged = rows.filter((r) => r.merged);
  // Values past the cap are rarer than every one we can see, so any active threshold merges
  // them too. Their row counts are unknown, hence `mergedRows` being a lower bound.
  const hidden = truncated ? Math.max(0, distinct - counts.length) : 0;
  const mergedCount = visibleMerged.length + (mergeMin > 0 ? hidden : 0);

  return {
    rows,
    total,
    distinct,
    truncated,
    mergedCount,
    mergedRows: visibleMerged.reduce((s, r) => s + r.count, 0),
  };
}
