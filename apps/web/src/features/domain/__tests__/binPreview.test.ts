/**
 * Unit tests for the column modal's preview tables (`binPreview.ts`).
 *
 * The tables' whole risk is that a grid of right-aligned numerals reads as authoritative.
 * So these tests are organised around WHICH figures are facts:
 *  - equal-width: exact edges (WEKA's own formula) and exact counts (WEKA's own histogram) —
 *    `estimated` must be false, and the counts must be the ones WEKA returned, untouched;
 *  - equal-frequency: edges and counts are both estimates — `estimated` must be true so the
 *    UI marks every figure;
 *  - supervised / auto: nothing is knowable in advance, so there must be no table at all;
 *  - categories: everything is exact, but the value LIST is capped at 200 server-side, so
 *    `truncated` must propagate and the hidden tail must be accounted for when merging.
 */
import { describe, expect, it } from "vitest";

import type { AttributeSummary, HistogramBin } from "@/api/datasets";

import {
  buildBinPreview,
  buildValuePreview,
  collapsePlan,
  rangeLabel,
  MAX_VISIBLE_ROWS,
} from "../binPreview";

const summaryOf = (over: Partial<AttributeSummary["numeric"]>): AttributeSummary =>
  ({ name: "age", type: "numeric", numeric: over }) as AttributeSummary;

const histogram = (counts: number[]): HistogramBin[] =>
  counts.map((count, i) => ({ lo: i, hi: i + 1, count }));

const SUMMARY = summaryOf({ min: 0, max: 100 });

describe("buildBinPreview — equal-width (everything is a fact)", () => {
  it("uses WEKA's own counts verbatim and marks the preview exact", () => {
    const preview = buildBinPreview({
      strategy: "width",
      bins: 4,
      summary: SUMMARY,
      exactCounts: histogram([10, 40, 30, 20]),
    })!;

    expect(preview.estimated).toBe(false);
    expect(preview.rows.map((r) => r.count)).toEqual([10, 40, 30, 20]);
    expect(preview.total).toBe(100);
  });

  it("places interior edges on WEKA's formula, min + (max-min)/n*k", () => {
    const preview = buildBinPreview({
      strategy: "width",
      bins: 4,
      summary: SUMMARY,
      exactCounts: histogram([1, 1, 1, 1]),
    })!;
    // Interior edges only: the outer two are open, because the first and last groups
    // genuinely run to the column's min/max.
    expect(preview.rows[0].lower).toBeNull();
    expect(preview.rows[0].upper).toBe(25);
    expect(preview.rows[1].lower).toBe(25);
    expect(preview.rows[2].lower).toBe(50);
    expect(preview.rows[3].lower).toBe(75);
    expect(preview.rows[3].upper).toBeNull();
  });

  it("counts sum to the total, and shares sum to 1", () => {
    const preview = buildBinPreview({
      strategy: "width",
      bins: 4,
      summary: SUMMARY,
      exactCounts: histogram([10, 40, 30, 20]),
    })!;
    expect(preview.rows.reduce((s, r) => s + r.count, 0)).toBe(preview.total);
    expect(preview.rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1, 9);
  });

  it("keeps zero-count groups rather than hiding them", () => {
    // An empty group is the honest signal that equal-width fits this column badly —
    // dropping the row would hide exactly the thing the user needs to see.
    const preview = buildBinPreview({
      strategy: "width",
      bins: 4,
      summary: SUMMARY,
      exactCounts: histogram([98, 2, 0, 0]),
    })!;
    expect(preview.rows).toHaveLength(4);
    expect(preview.rows.map((r) => r.count)).toEqual([98, 2, 0, 0]);
  });

  it("returns null until WEKA's counts arrive, rather than guessing", () => {
    expect(
      buildBinPreview({ strategy: "width", bins: 4, summary: SUMMARY, exactCounts: undefined }),
    ).toBeNull();
    expect(
      buildBinPreview({ strategy: "width", bins: 4, summary: SUMMARY, exactCounts: [] }),
    ).toBeNull();
  });
});

describe("buildBinPreview — equal-frequency (everything is an estimate)", () => {
  it("marks the preview estimated so every figure gets a ≈", () => {
    const preview = buildBinPreview({
      strategy: "freq",
      bins: 4,
      summary: SUMMARY,
      stripBins: histogram([25, 25, 25, 25]),
    })!;
    expect(preview.estimated).toBe(true);
  });

  it("splits rows roughly evenly, which is what equal-frequency means", () => {
    const preview = buildBinPreview({
      strategy: "freq",
      bins: 4,
      summary: SUMMARY,
      stripBins: histogram([25, 25, 25, 25]),
    })!;
    expect(preview.rows).toHaveLength(4);
    for (const row of preview.rows) expect(row.share).toBeCloseTo(0.25, 9);
  });

  it("returns null without a histogram to estimate from", () => {
    expect(
      buildBinPreview({ strategy: "freq", bins: 4, summary: SUMMARY, stripBins: [] }),
    ).toBeNull();
  });
});

describe("buildBinPreview — nothing knowable in advance", () => {
  it("returns null for target-guided, whose cut points WEKA derives at train time", () => {
    expect(
      buildBinPreview({
        strategy: "supervised",
        bins: 4,
        summary: SUMMARY,
        stripBins: histogram([25, 25, 25, 25]),
      }),
    ).toBeNull();
  });

  it("returns null for auto, which picks the bin COUNT at train time too", () => {
    expect(
      buildBinPreview({
        strategy: "width",
        bins: 4,
        summary: SUMMARY,
        auto: true,
        exactCounts: histogram([1, 1, 1, 1]),
      }),
    ).toBeNull();
  });

  it("returns null without a usable range", () => {
    const flat = summaryOf({ min: 5, max: 5 });
    expect(
      buildBinPreview({ strategy: "width", bins: 4, summary: flat, exactCounts: histogram([1]) }),
    ).toBeNull();
    expect(buildBinPreview({ strategy: "width", bins: 4, summary: undefined })).toBeNull();
  });
});

describe("rangeLabel", () => {
  const row = (lower: number | null, upper: number | null) => ({
    index: 1,
    lower,
    upper,
    count: 1,
    share: 1,
  });

  it("uses open-ended wording at both extremes", () => {
    expect(rangeLabel(row(null, 25), false)).toBe("up to 25");
    expect(rangeLabel(row(75, null), false)).toBe("75 and above");
  });

  it("marks every figure when the ranges are estimates", () => {
    expect(rangeLabel(row(25, 50), true)).toBe("≈25 to ≈50");
    expect(rangeLabel(row(null, 25), true)).toBe("up to ≈25");
  });

  it("leaves exact ranges unmarked", () => {
    expect(rangeLabel(row(25, 50), false)).toBe("25 to 50");
  });
});

describe("collapsePlan", () => {
  it("keeps every row while the table is small enough to scan", () => {
    expect(collapsePlan(MAX_VISIBLE_ROWS, false)).toBeNull();
  });

  it("folds the middle once there are too many rows", () => {
    const plan = collapsePlan(20, false)!;
    expect(plan.head + plan.tail + plan.hidden).toBe(20);
    expect(plan.hidden).toBeGreaterThan(0);
  });

  it("shows everything once expanded", () => {
    expect(collapsePlan(20, true)).toBeNull();
  });
});

describe("buildValuePreview — the categories cast (every figure is a fact)", () => {
  const withCounts = (
    valueCounts: Record<string, number>,
    over: Partial<AttributeSummary> = {},
  ): AttributeSummary =>
    ({
      name: "marital",
      type: "numeric",
      distinct: Object.keys(valueCounts).length,
      valueCounts,
      ...over,
    }) as AttributeSummary;

  const COUNTS = { married: 60, single: 25, divorced: 10, widowed: 5 };

  it("orders values most-frequent-first with shares summing to 1", () => {
    const preview = buildValuePreview({ summary: withCounts(COUNTS), mergeMin: 0 })!;
    expect(preview.rows.map((r) => r.value)).toEqual([
      "married",
      "single",
      "divorced",
      "widowed",
    ]);
    expect(preview.total).toBe(100);
    expect(preview.rows.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1, 9);
  });

  it("merges nothing while the threshold is off", () => {
    const preview = buildValuePreview({ summary: withCounts(COUNTS), mergeMin: 0 })!;
    expect(preview.rows.every((r) => !r.merged)).toBe(true);
    expect(preview.mergedCount).toBe(0);
  });

  it("keeps a value sitting exactly ON the threshold", () => {
    // WEKA's -N is a MINIMUM to survive, so count === threshold is kept, not merged.
    // The boundary is the whole reason this test exists.
    const preview = buildValuePreview({ summary: withCounts(COUNTS), mergeMin: 10 })!;
    const divorced = preview.rows.find((r) => r.value === "divorced")!;
    const widowed = preview.rows.find((r) => r.value === "widowed")!;
    expect(divorced.count).toBe(10);
    expect(divorced.merged).toBe(false);
    expect(widowed.merged).toBe(true);
    expect(preview.mergedCount).toBe(1);
    expect(preview.mergedRows).toBe(5);
  });

  it("totals the merged rows for the 'other' summary", () => {
    const preview = buildValuePreview({ summary: withCounts(COUNTS), mergeMin: 26 })!;
    // Everything but "married" falls below 26.
    expect(preview.mergedCount).toBe(3);
    expect(preview.mergedRows).toBe(25 + 10 + 5);
  });

  it("counts values hidden by truncation as merged, since they're rarer still", () => {
    const preview = buildValuePreview({
      summary: withCounts(COUNTS, { distinct: 300, valueCountsTruncated: true }),
      mergeMin: 10,
    })!;
    expect(preview.truncated).toBe(true);
    expect(preview.distinct).toBe(300);
    // 1 visible below the threshold + the 296 we can't see.
    expect(preview.mergedCount).toBe(1 + (300 - 4));
  });

  it("does not claim hidden values merge when merging is off", () => {
    const preview = buildValuePreview({
      summary: withCounts(COUNTS, { distinct: 300, valueCountsTruncated: true }),
      mergeMin: 0,
    })!;
    expect(preview.mergedCount).toBe(0);
  });

  it("returns null when the backend gave no per-value counts", () => {
    expect(buildValuePreview({ summary: undefined, mergeMin: 0 })).toBeNull();
    expect(
      buildValuePreview({ summary: { name: "x", type: "numeric" } as AttributeSummary, mergeMin: 0 }),
    ).toBeNull();
  });
});
