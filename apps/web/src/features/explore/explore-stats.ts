/**
 * Pure helpers for the Explore feature — ported verbatim from
 * web-prototype/explore-view.jsx. Column-shape classification, numeric stats
 * (quantiles / IQR / outliers), coarse + fine binning, categorical counting,
 * the file-level quality model, prose findings, Pearson correlation, the
 * tile-dialog / column-pill content builders, and the local number formatters.
 *
 * The prototype keeps its OWN fmtNum/fmtInt/pct/pctFine with specific behavior
 * (em-dash for null, fixed decimals); they live here so the render is exact.
 */
import type { AttributeSummary, HistogramBin } from "@/api/datasets";
import { nominalValueShares } from "@/api/datasets";
import type { Column, Fixture, PreviewCell, PreviewRow } from "@/api/types";
import { extractCategoricalValues } from "@/mocks/preview";

import type { BarRow } from "./ChartBars";

// A value whose full-dataset share is below this is flagged as a "rare value".
const RARE_VALUE_SHARE_PCT = 1;

// ── Constants ────────────────────────────────────────────────────────
export const HICARD_LIMIT = 12; // distinct values above which we don't chart
export const NUM_BINS = 12;
export const CARD_BINS = 5; // coarse, human-readable bins on the card face
export const PREVIEW_LIMIT = 10; // hard cap on rows shown in Data Preview tab

// ── Number formatters (local, exact behavior) ────────────────────────
export function fmtNum(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "–";
  if (Number.isInteger(n)) return n.toLocaleString();
  return (Math.round(n * 100) / 100).toLocaleString();
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString();
}

export function pct(part: number, whole: number): number {
  if (!whole) return 0;
  return Math.round((part / whole) * 100);
}

export function pctFine(part: number, whole: number): string {
  if (!whole) return "0";
  const p = (part / whole) * 100;
  if (p === 0) return "0";
  if (p < 0.01) return "<0.01";
  if (p < 1) return p.toFixed(2);
  return p.toFixed(p < 10 ? 1 : 0);
}

// ── Column-shape classification ──────────────────────────────────────
export type ColumnKind = "id" | "yesno" | "numeric" | "category";

export interface ColumnClass {
  kind: ColumnKind;
  chip: string;
  chipClass: string;
}

export function classifyColumn(
  col: Column,
  colIndex: number,
  values: PreviewCell[],
  distinctCount: number,
  /** Population the distinct count is drawn from (full-dataset count when known,
   *  else the preview sample size). Defaults to `values.length` for callers that
   *  only have the preview. */
  population: number = values.length,
): ColumnClass {
  const idByName = colIndex === 0 && /(^|_)id$/i.test(col.name);
  const looksUnique = distinctCount >= Math.max(20, population * 0.9);
  if (idByName || (col.type === "categorical" && looksUnique)) {
    return { kind: "id", chip: "ID-like", chipClass: "id" };
  }
  if (col.type === "boolean" || (col.type !== "numeric" && distinctCount === 2)) {
    return { kind: "yesno", chip: "Yes / No", chipClass: "yn" };
  }
  if (col.type === "numeric") {
    return { kind: "numeric", chip: "Numeric", chipClass: "num" };
  }
  return { kind: "category", chip: "Category", chipClass: "cat" };
}

/**
 * Classify a column straight from the raw inputs the render has on hand (rows,
 * fixture, optional full-dataset summary), deriving the same distinct-count +
 * population that `ColumnCard` uses. Extracted so the column modal's header badge
 * and the card's own header stay in lockstep — both go through this one path.
 */
export function classifyForColumn(
  col: Column,
  colIndex: number,
  rows: PreviewRow[],
  fixture: Fixture,
  summary?: AttributeSummary,
): ColumnClass {
  const values = rows.map((r) => r[colIndex]);
  let distinctCount: number;
  if (summary?.distinct != null) {
    distinctCount = summary.distinct;
  } else if (col.type === "numeric") {
    distinctCount = new Set(values).size;
  } else {
    distinctCount = extractCategoricalValues(fixture, col.name).length;
  }
  const population = summary?.count ?? values.length;
  return classifyColumn(col, colIndex, values, distinctCount, population);
}

/**
 * Reshape a full, descending-sorted list of categorical bar rows into "top-N + a
 * summed rollup". The first `topN` rows are kept as-is; any remainder collapses
 * into one trailing `"{k} more…"` row whose count is the summed leftover (so its
 * bar length and % stay exact). Returns the input unchanged when there is nothing
 * to roll up. `total` is the denominator for the rollup's percentage — pass the
 * full non-missing count so the rollup's % matches the individual rows'.
 */
export function rollupBars(rows: BarRow[], topN: number, total: number): BarRow[] {
  if (rows.length <= topN + 1) return rows;
  const head = rows.slice(0, topN);
  const tail = rows.slice(topN);
  const leftover = tail.reduce((s, r) => s + r.count, 0);
  return head.concat({
    label: tail.length + " more…",
    count: leftover,
    value: pct(leftover, total) + "%",
    variant: "more",
  });
}

// ── Numeric helpers — quantiles, coarse bins, fine bins ──────────────
export function quantile(sortedNums: number[], q: number): number | null {
  if (sortedNums.length === 0) return null;
  const pos = (sortedNums.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedNums[lo];
  return sortedNums[lo] + (sortedNums[hi] - sortedNums[lo]) * (pos - lo);
}

export interface NumericStats {
  nums: number[];
  n: number;
  min: number;
  max: number;
  q1: number;
  med: number;
  q3: number;
  mean: number;
  outliers: number;
  loFence: number;
  hiFence: number;
  /** Set by callers for labelling (box plot / table). */
  label?: string;
}

export function numericStats(values: PreviewCell[]): NumericStats | null {
  const nums = values
    .map(Number)
    .filter((v) => !Number.isNaN(v))
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const min = nums[0];
  const max = nums[nums.length - 1];
  const q1 = quantile(nums, 0.25) as number;
  const med = quantile(nums, 0.5) as number;
  const q3 = quantile(nums, 0.75) as number;
  const iqr = q3 - q1;
  const loFence = q1 - 1.5 * iqr;
  const hiFence = q3 + 1.5 * iqr;
  let outliers = 0;
  for (let i = 0; i < nums.length; i++) {
    if (nums[i] < loFence || nums[i] > hiFence) outliers++;
  }
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  return { nums, n: nums.length, min, max, q1, med, q3, mean, outliers, loFence, hiFence };
}

/**
 * Build NumericStats from a full-dataset attribute summary (WEKA), so the numeric
 * finding describes the whole file rather than the 10-row preview.
 *
 * `nums` is left empty: the finding reads only the aggregates below (q1/q3/
 * med/min/max/mean/outliers/n), never the raw values — the raw distribution is drawn
 * from the fetched histogram instead. Returns null when the summary lacks numeric
 * stats (e.g. an all-missing column).
 */
export function statsFromSummary(attr: AttributeSummary): NumericStats | null {
  const num = attr.numeric;
  if (
    !num ||
    num.min == null ||
    num.max == null ||
    num.q1 == null ||
    num.median == null ||
    num.q3 == null
  ) {
    return null;
  }
  const n = attr.count ?? 0;
  const mean = num.mean ?? (num.q1 + num.q3) / 2;
  return {
    nums: [],
    n,
    min: num.min,
    max: num.max,
    q1: num.q1,
    med: num.median,
    q3: num.q3,
    mean,
    outliers: num.outlierCount ?? 0,
    loFence: num.q1 - 1.5 * (num.q3 - num.q1),
    hiFence: num.q3 + 1.5 * (num.q3 - num.q1),
  };
}

export interface BinResult {
  counts: number[];
  labels: string[];
}

// Coarse, label-friendly bins for the card face (≤ CARD_BINS rows).
export function coarseBins(stats: NumericStats): BinResult {
  const { min, max } = stats;
  const span = max - min || 1;
  const isInt = stats.nums.every(Number.isInteger);
  const nBins = Math.min(CARD_BINS, Math.max(2, Math.round(Math.sqrt(stats.n / 50)) + 2));
  const step = span / nBins;
  const edges: number[] = [];
  for (let i = 0; i <= nBins; i++) edges.push(min + step * i);
  const counts = new Array<number>(nBins).fill(0);
  for (const v of stats.nums) {
    let b = Math.floor((v - min) / step);
    if (b >= nBins) b = nBins - 1;
    if (b < 0) b = 0;
    counts[b]++;
  }
  const labels: string[] = [];
  for (let i = 0; i < nBins; i++) {
    const lo = edges[i];
    const hi = edges[i + 1];
    if (isInt && step <= 1.0001) {
      labels.push(fmtInt(lo));
    } else if (isInt) {
      labels.push(fmtInt(Math.ceil(lo)) + "–" + fmtInt(Math.floor(hi)));
    } else {
      labels.push(fmtNum(Math.round(lo)) + "–" + fmtNum(Math.round(hi)));
    }
  }
  return { counts, labels };
}

/**
 * Map full-dataset WEKA histogram bins (`{lo,hi,count}`) to the card's BarRow[],
 * using the same `lo–hi` label formatting as coarseBins so a fetched histogram
 * reads identically to the preview-derived one it replaces.
 */
export function binsToBarRows(bins: HistogramBin[]): BarRow[] {
  const allInt = bins.every(
    (b) => Number.isInteger(b.lo ?? 0) && Number.isInteger(b.hi ?? 0),
  );
  return bins.map((b) => {
    const lo = b.lo ?? 0;
    const hi = b.hi ?? 0;
    const tight = hi - lo <= 1.0001;
    const label =
      allInt && tight
        ? fmtInt(lo)
        : allInt
          ? fmtInt(Math.ceil(lo)) + "–" + fmtInt(Math.floor(hi))
          : fmtNum(Math.round(lo)) + "–" + fmtNum(Math.round(hi));
    return { label, count: b.count, value: b.count.toLocaleString() };
  });
}

// Fine bins for the gated histogram / box-plot positioning.
export function fineBins(stats: NumericStats): number[] {
  const { min, max } = stats;
  const span = max - min || 1;
  const counts = new Array<number>(NUM_BINS).fill(0);
  for (const v of stats.nums) {
    const b = Math.min(NUM_BINS - 1, Math.floor(((v - min) / span) * NUM_BINS));
    counts[b]++;
  }
  return counts;
}

export function categoricalCounts(values: PreviewCell[], valueSet: string[]): number[] {
  const idx = new Map(valueSet.map((v, i) => [v, i]));
  const counts = new Array<number>(valueSet.length).fill(0);
  for (const raw of values) {
    const i = idx.get(String(raw));
    if (i != null) counts[i]++;
  }
  return counts;
}

// ── File-level quality model ─────────────────────────────────────────
export interface PerColQuality {
  name: string;
  type: Column["type"];
  kind: ColumnKind;
  missingCount: number;
  outlierCount: number;
  rareValue: boolean;
}

export interface QualityModel {
  perCol: PerColQuality[];
  missingMask: boolean[][];
  outlierMask: boolean[][];
  totalMissing: number;
  totalOutliers: number;
  nRows: number;
  nCols: number;
}

/**
 * Build the file-level quality model the Explore tabs render.
 *
 * `summary` (present for a real WEKA upload) makes the **Overview** tab
 * fully full-dataset: per-column missing/outlier counts, the `kind`
 * classification, `rareValue`, `nRows`, and the totals are all sourced from the
 * whole-dataset per-attribute summary — the 10-row preview is never consulted for
 * those. When `summary` is absent (mock fixtures) the original preview-derived
 * path runs unchanged, including the seeded-missing demo behaviour.
 *
 * The `missingMask`/`outlierMask` grids are ALWAYS preview-scoped (one row per
 * preview row) — they drive per-cell highlighting in the Data Preview and
 * Visualization tabs, which legitimately show a sample. The Overview does not read
 * them. So with a real summary the masks and the counts describe different scopes
 * by design: masks = the sampled rows, counts/totals = the whole dataset.
 */
export function buildQualityModel(
  fixture: Fixture,
  rows: PreviewRow[],
  summary?: AttributeSummary[] | null,
): QualityModel {
  const cols = fixture.columns;
  const nPreviewRows = rows.length;
  const nCols = cols.length;
  const missingMask: boolean[][] = rows.map(() => new Array<boolean>(nCols).fill(false));
  const outlierMask: boolean[][] = rows.map(() => new Array<boolean>(nCols).fill(false));

  const isChurn = fixture.name === "customer_churn.csv";
  const isTickets = fixture.name === "support_tickets.csv";

  const seedMissing = (colName: string, count: number): void => {
    const ci = cols.findIndex((c) => c.name === colName);
    if (ci < 0) return;
    const step = 433;
    let r = (colName.length * 17 + 7) % nPreviewRows;
    for (let k = 0; k < count; k++) {
      missingMask[r][ci] = true;
      r = (r + step) % nPreviewRows;
    }
  };

  // Seeded demo missing values only apply to the preview-derived (mock) path.
  if (!summary) {
    if (isChurn) {
      seedMissing("payment_method", 8);
      seedMissing("avg_session_min", 3);
      seedMissing("contract_type", 2);
    } else if (isTickets) {
      seedMissing("avg_resolution_hours", 5);
      seedMissing("escalated", 2);
    }
  }

  const summaryByName = new Map<string, AttributeSummary>();
  if (summary) for (const a of summary) summaryByName.set(a.name, a);

  const perCol: PerColQuality[] = cols.map((c, ci) => {
    const values = rows.map((r) => r[ci]);
    const attr = summaryByName.get(c.name);

    // Distinct count and classification: full-dataset when a summary is present,
    // else preview-derived. classifyColumn's `looksUnique` test compares distinct
    // against the sample size, so pass the matching population size as the values
    // length via a synthetic-length array is avoided by classifying inline below.
    const distinctCount =
      attr?.distinct != null
        ? attr.distinct
        : c.type === "numeric"
          ? new Set(values).size
          : extractCategoricalValues(fixture, c.name).length;
    // Population size for the "looks unique" heuristic: full non-missing count for
    // a real summary, else the preview length.
    const population =
      attr?.count != null ? attr.count : values.length;
    const kind = classifyColumn(c, ci, values, distinctCount, population).kind;

    if (attr) {
      // ── Full-dataset path (Overview) ──────────────────────────────────
      const missingCount = attr.missing ?? 0;
      const outlierCount =
        kind === "numeric" ? attr.numeric?.outlierCount ?? 0 : 0;
      const rareValue =
        kind === "category" &&
        nominalValueShares(attr).some((s) => s.pct > 0 && s.pct < RARE_VALUE_SHARE_PCT);
      return { name: c.name, type: c.type, kind, missingCount, outlierCount, rareValue };
    }

    // ── Preview-derived path (mock fixtures) — unchanged ────────────────
    let missingCount = 0;
    for (let r = 0; r < nPreviewRows; r++) if (missingMask[r][ci]) missingCount++;

    let outlierCount = 0;
    if (c.type === "numeric" && kind === "numeric") {
      const stats = numericStats(values.filter((_, r) => !missingMask[r][ci]));
      if (stats) {
        for (let r = 0; r < nPreviewRows; r++) {
          if (missingMask[r][ci]) continue;
          const v = Number(values[r]);
          if (Number.isNaN(v)) continue;
          if (v < stats.loFence || v > stats.hiFence) {
            outlierMask[r][ci] = true;
            outlierCount++;
          }
        }
      }
    }

    const rareValue = c.name === "plan_tier" && kind === "category";

    return { name: c.name, type: c.type, kind, missingCount, outlierCount, rareValue };
  });

  // Totals + nRows: full-dataset when a summary is present (sum the per-col counts
  // and use the true row count), else preview-scoped from the masks.
  let totalMissing = 0;
  let totalOutliers = 0;
  let nRows: number;
  if (summary) {
    for (const pc of perCol) {
      totalMissing += pc.missingCount;
      totalOutliers += pc.outlierCount;
    }
    nRows = fixture.rows;
  } else {
    for (let r = 0; r < nPreviewRows; r++) {
      for (let c = 0; c < nCols; c++) {
        if (missingMask[r][c]) totalMissing++;
        if (outlierMask[r][c]) totalOutliers++;
      }
    }
    nRows = nPreviewRows;
  }

  return { perCol, missingMask, outlierMask, totalMissing, totalOutliers, nRows, nCols };
}

// ── Prose findings — generated, not hard-coded ───────────────────────
export interface Finding {
  lead: string;
  strong: string;
  tail: string;
  accent: string | null;
}

export function numericFinding(stats: NumericStats): Finding {
  const heavyTail =
    stats.outliers > 0 && stats.max > stats.q3 + 3 * (stats.q3 - stats.q1 || 1);
  const band = fmtNum(stats.q1) + "–" + fmtNum(stats.q3);
  if (heavyTail) {
    return {
      lead: "Half of all rows sit between ",
      strong: band,
      tail: ". ",
      accent: "A handful go much higher — up to " + fmtNum(stats.max) + ".",
    };
  }
  return {
    lead: "Most values land between ",
    strong: band,
    tail:
      " (median " +
      fmtNum(stats.med) +
      ", range " +
      fmtNum(stats.min) +
      "–" +
      fmtNum(stats.max) +
      ").",
    accent: null,
  };
}

export function categoricalFinding(
  valueSet: string[],
  counts: number[],
  total: number,
): Finding {
  const order = counts.map((c, i): [number, number] => [c, i]).sort((a, b) => b[0] - a[0]);
  const topV = valueSet[order[0][1]];
  const topPct = pct(order[0][0], total);
  const rare = order[order.length - 1];
  const rarePct = pct(rare[0], total);
  const lead = topPct >= 50 ? "Most rows are " : "The most common value is ";
  return {
    lead,
    strong: topV + " (" + topPct + "%)",
    tail:
      order.length > 1 && rarePct <= 12
        ? ". " + valueSet[rare[1]] + " is rare (" + rarePct + "%)."
        : ".",
    accent: null,
  };
}

export function yesNoFinding(valueSet: string[], counts: number[], total: number): Finding {
  const order = counts.map((c, i): [number, number] => [c, i]).sort((a, b) => b[0] - a[0]);
  const majorV = valueSet[order[0][1]];
  const minorV = valueSet[order[order.length - 1][1]];
  const minorPct = pct(order[order.length - 1][0], total);
  const majorPct = pct(order[0][0], total);
  if (majorPct - minorPct <= 12) {
    return {
      lead: "Roughly an even split — ",
      strong: majorPct + "% " + majorV,
      tail: " vs " + minorPct + "% " + minorV + ".",
      accent: null,
    };
  }
  const ratio = minorPct > 0 ? Math.max(2, Math.round(100 / minorPct)) : null;
  return {
    lead: ratio ? "About " : "Only ",
    strong: ratio ? "1 in " + ratio + " rows" : minorPct + "%",
    tail: " are " + minorV + " — most are " + majorV + ".",
    accent: null,
  };
}

// ── Correlation (Pearson) between numeric columns ────────────────────
export function pearson(a: number[], b: number[]): number {
  const n = a.length;
  if (n === 0) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    sa += a[i];
    sb += b[i];
  }
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const den = Math.sqrt(da * db);
  return den === 0 ? 0 : num / den;
}

/**
 * Correlation-cell colour: a single blue ramp keyed to absolute magnitude.
 *
 * Sign is deliberately NOT in the colour — the printed minus already carries
 * it, so -.59 and .59 share a fill. An earlier diverging version spent caution
 * amber on the negative half, which read as a warning: amber means "needs
 * attention" everywhere else in this app, and a negative correlation is not a
 * problem. One action blue is also what the design system allots per screen.
 *
 * This is the one part of the Explore migration that needed code rather than
 * scoped CSS — the values land as inline styles, which no stylesheet can
 * override. Colour here is the data, not decoration: it encodes strength
 * across a whole grid of numbers too dense to scan individually.
 */
export function heatStyle(r: number): { background: string; color: string } {
  const mag = Math.min(1, Math.abs(r));
  return {
    background:
      "color-mix(in srgb, var(--action) " +
      Math.round(mag * 100) +
      "%, var(--paper-sunken))",
    color: mag > 0.55 ? "var(--paper)" : "var(--ink)",
  };
}

/**
 * The diagonal sits outside the colour scale. A column against itself is
 * always 1.00 — structural, not a finding — so painting it the darkest blue
 * would spend the top of the ramp on the one cell that says nothing. Muted
 * instead, which leaves full strength to mean a genuinely strong relationship.
 */
export function heatDiagonalStyle(): { background: string; color: string } {
  return { background: "var(--paper-sunken)", color: "var(--ink-faint)" };
}

// ── Target resolution relative to THIS file ──────────────────────────
export interface TargetCtx {
  resolvable: boolean;
  targetColName: string | null;
  message?: string;
}

/**
 * Resolve the chosen prediction target relative to THIS file. `targetKey` is
 * the workflow store's `targetCol` (a `fileId:colName` / `shared:colName`
 * key, or null).
 */
export function resolveTarget(fixture: Fixture, targetKey: string | null): TargetCtx {
  if (!targetKey) {
    return {
      resolvable: false,
      targetColName: null,
      message:
        "No prediction target chosen yet. Pick one on the Domain step to see how each column relates to the target.",
    };
  }
  const targetColName = targetKey.slice(targetKey.indexOf(":") + 1);
  const colNames = fixture.columns.map((c) => c.name);
  if (colNames.indexOf(targetColName) < 0) {
    return {
      resolvable: false,
      targetColName,
      message:
        'The prediction target "' +
        targetColName +
        '" is in a different file. The distributions and data quality below still apply.',
    };
  }
  return { resolvable: true, targetColName };
}

// ── Tile dialog content builder ──────────────────────────────────────
export type TileKind = "rows" | "columns" | "missing" | "outliers" | "duplicates";

export interface TileDialog {
  eyebrow: string;
  title: string;
  paragraphs: string[];
  footer: string | null;
}

export function buildTileDialog(
  kind: TileKind,
  fixture: Fixture,
  quality: QualityModel,
): TileDialog {
  // Full-dataset row count (not the preview length) so the rows-tile modal and the
  // missing/outlier "% of cells" figures describe the whole file.
  const nRows = quality.nRows;
  const nCols = fixture.columns.length;
  const totalCells = nRows * nCols;

  if (kind === "rows") {
    return {
      eyebrow: "METRIC · ROWS",
      title: fmtInt(nRows) + " rows",
      paragraphs: [
        "Every row in this file is one entry. For " +
          fixture.name +
          ", that's one entry per row across " +
          fmtInt(nRows) +
          " rows total.",
        "The system uses these rows as its training examples — more rows " +
          "usually means a model that generalises better, as long as the " +
          "data quality holds up.",
        "A useful rule of thumb: classification problems want at least a " +
          "few hundred examples per class. With " +
          fmtInt(nRows) +
          " rows " +
          (nRows >= 1000
            ? "you're comfortably in that range."
            : "you're on the lighter side — fine, but keep an eye on the " +
              "class distribution."),
      ],
      footer: null,
    };
  }

  if (kind === "columns") {
    let numeric = 0;
    let categorical = 0;
    let idLike = 0;
    let boolean = 0;
    fixture.columns.forEach((c, i) => {
      const looksId = i === 0 && /(^|_)id$/i.test(c.name);
      if (looksId) {
        idLike++;
        return;
      }
      if (c.type === "numeric") numeric++;
      else if (c.type === "boolean") boolean++;
      else categorical++;
    });
    const parts: string[] = [];
    if (numeric) parts.push(numeric + " numeric");
    if (categorical) parts.push(categorical + " categorical");
    if (boolean) parts.push(boolean + " yes/no");
    if (idLike) parts.push(idLike + " looks like an ID");
    return {
      eyebrow: "METRIC · COLUMNS",
      title: fmtInt(nCols) + " columns",
      paragraphs: [
        "Columns are the attributes the system has to work with. Each one " +
          "becomes a possible signal the model can learn from — or, in the " +
          "case of the prediction target, the thing it learns to predict.",
        "In this file: " + parts.join(", ") + ".",
        "Different column types are handled differently before training. " +
          "Numeric columns are scaled so units don't dominate, categorical " +
          "columns are one-hot encoded, and ID-like columns are dropped " +
          "(they identify rows but don't predict anything). See the " +
          '"Columns in this file" section for a per-column breakdown.',
      ],
      footer: null,
    };
  }

  if (kind === "missing") {
    const cols = quality.perCol
      .filter((c) => c.missingCount > 0)
      .sort((a, b) => b.missingCount - a.missingCount);
    if (quality.totalMissing === 0) {
      return {
        eyebrow: "DATA QUALITY · MISSING",
        title: "No missing values",
        paragraphs: [
          "Every cell in this file has a value. That's rare in real-world " + "data and worth noting.",
          "When data is missing, the system has to decide what to do: drop " +
            "the row, fill it in with a sensible default, or treat " +
            '"missing" as its own category. Because there\'s nothing missing ' +
            "here, none of that applies — the system can use every row.",
        ],
        footer: "✓ Verified during parsing.",
      };
    }
    const topList = cols
      .slice(0, 3)
      .map((c) => c.name + " (" + fmtInt(c.missingCount) + ")")
      .join(", ");
    return {
      eyebrow: "DATA QUALITY · MISSING",
      title: fmtInt(quality.totalMissing) + " missing value" + (quality.totalMissing === 1 ? "" : "s"),
      paragraphs: [
        "That's " +
          pctFine(quality.totalMissing, totalCells) +
          "% of all cells in the file — small, but worth flagging.",
        "The gaps are concentrated in " +
          cols.length +
          " column" +
          (cols.length === 1 ? "" : "s") +
          ": " +
          topList +
          (cols.length > 3 ? ", and " + (cols.length - 3) + " more." : "."),
        "Before training, the system fills these in automatically. For " +
          "numeric columns it uses the median of the non-missing values; " +
          "for categorical columns it uses the most common value. This " +
          "preserves every row and avoids throwing data away. You don't " +
          "need to do anything.",
      ],
      footer: "See the Missing Values by Column list below for the per-column breakdown.",
    };
  }

  if (kind === "outliers") {
    const cols = quality.perCol
      .filter((c) => c.outlierCount > 0)
      .sort((a, b) => b.outlierCount - a.outlierCount);
    if (quality.totalOutliers === 0) {
      return {
        eyebrow: "DATA QUALITY · OUTLIERS",
        title: "No outliers detected",
        paragraphs: [
          "No numeric column has values that sit far from the rest. The " +
            "system uses the standard 1.5×IQR rule — anything more than 1.5 " +
            "times the interquartile range below Q1 or above Q3 is flagged " +
            "as an outlier.",
          "On this file, every numeric value falls inside that range. " +
            "That doesn't mean the data is perfect, but it does mean " +
            "there are no extreme cases pulling the model in odd directions.",
        ],
        footer: "✓ Verified across every numeric column.",
      };
    }
    const topList = cols
      .slice(0, 3)
      .map((c) => c.name + " (" + fmtInt(c.outlierCount) + ")")
      .join(", ");
    return {
      eyebrow: "DATA QUALITY · OUTLIERS",
      title:
        fmtInt(quality.totalOutliers) + " outlier value" + (quality.totalOutliers === 1 ? "" : "s"),
      paragraphs: [
        "These are values that sit unusually far from the rest in their " +
          "column. The system uses the standard 1.5×IQR rule — anything " +
          "beyond 1.5 times the interquartile range past Q1 or Q3 counts " +
          "as an outlier.",
        "Found in " +
          cols.length +
          " numeric column" +
          (cols.length === 1 ? "" : "s") +
          ": " +
          topList +
          (cols.length > 3 ? ", and " + (cols.length - 3) + " more." : "."),
        "The system keeps these rows — they're often the most interesting " +
          "cases. Instead of dropping them, it rescales each numeric column " +
          "so the extreme values don't dominate training. Still, it's " +
          "worth a glance: if any of the highest values look like data-entry " +
          "mistakes rather than real cases, you'd want to know.",
      ],
      footer: "See the Outliers by Column list below — clicking a column opens its details.",
    };
  }

  // duplicates
  return {
    eyebrow: "DATA QUALITY · DUPLICATES",
    title: "No duplicate rows",
    paragraphs: [
      "Every row in this file is unique. The system checked by comparing " +
        "every column at once — two rows only count as duplicates if every " +
        "cell matches.",
      "Duplicate rows are a problem because they bias the model toward " +
        "whatever the duplicated row says. Some duplicates are honest (two " +
        "real customers happen to have identical column values), but most are " +
        "data-pipeline accidents — the same row getting ingested twice.",
      "Because there are none here, the system can use every row exactly " +
        "once. Nothing for you to do.",
    ],
    footer: "✓ Verified during parsing.",
  };
}
