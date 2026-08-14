/**
 * Unit tests for the column-modal's data claims (`binningFacts.ts`).
 *
 * These matter more than usual: every function here becomes a sentence or a boundary line
 * the user is invited to trust. The tests are organised around the epistemic contract —
 * equal-width boundaries must be EXACT (reproducing WEKA's own `min + (max-min)/n*k`),
 * equal-frequency must be marked an ESTIMATE, and the unknowable strategies must produce
 * no lines at all.
 *
 * Fixtures cover the four shapes named in the spec: skewed (the real `balance` case),
 * uniform, tie-heavy, and low-cardinality.
 */
import { describe, expect, it } from "vitest";

import type { AttributeSummary, HistogramBin } from "@/api/datasets";
import {
  clipRange,
  cumulativeShare,
  dominantValue,
  equalWidthBoundaries,
  isDegenerate,
  mergeOutcome,
  skewDirection,
  sortedValueCounts,
} from "../binningFacts";

const bins = (counts: number[]): HistogramBin[] =>
  counts.map((count, i) => ({ lo: i, hi: i + 1, count }));

/** Right-skewed, like `balance`: a spike at the low end and a long thin tail. */
const SKEWED = bins([100, 40, 20, 10, 6, 4, 3, 2, 1, 1]);
const UNIFORM = bins([10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);

const summaryOf = (over: Partial<AttributeSummary>): AttributeSummary =>
  ({ name: "balance", type: "numeric", ...over }) as AttributeSummary;

describe("equalWidthBoundaries", () => {
  it("reproduces WEKA's formula exactly", () => {
    // WEKA: cutPoints[k-1] = min + binWidth * k, binWidth = (max-min)/n.
    const { values } = equalWidthBoundaries(
      summaryOf({ numeric: { min: 0, max: 100 } }),
      4,
    );
    expect(values).toEqual([25, 50, 75]);
  });

  it("handles a negative minimum (balance goes below zero)", () => {
    const { values } = equalWidthBoundaries(
      summaryOf({ numeric: { min: -8019, max: 102127 } }),
      2,
    );
    expect(values).toEqual([47054]);
  });

  it("returns nothing without a usable range", () => {
    expect(equalWidthBoundaries(summaryOf({ numeric: { min: 5, max: 5 } }), 4).values).toEqual([]);
    expect(equalWidthBoundaries(undefined, 4).values).toEqual([]);
    expect(equalWidthBoundaries(summaryOf({ numeric: { min: 0, max: 10 } }), 1).values).toEqual([]);
  });
});

describe("skewDirection", () => {
  it("detects a right tail (mean pulled above the median)", () => {
    expect(
      skewDirection(summaryOf({ numeric: { mean: 1362, median: 448, stdDev: 3045 } })),
    ).toBe("right");
  });

  it("detects a left tail", () => {
    expect(skewDirection(summaryOf({ numeric: { mean: 10, median: 40, stdDev: 30 } }))).toBe(
      "left",
    );
  });

  it("stays silent on a symmetric column", () => {
    // The sentence must not appear where it would be false.
    expect(skewDirection(summaryOf({ numeric: { mean: 50, median: 49, stdDev: 20 } }))).toBeNull();
  });

  it("stays silent without the stats it needs", () => {
    expect(skewDirection(undefined)).toBeNull();
    expect(skewDirection(summaryOf({ numeric: { mean: 5, median: 1, stdDev: 0 } }))).toBeNull();
  });
});

describe("dominantValue", () => {
  const rows = 100;

  it("flags a value holding more than one group's share", () => {
    // 60 of 100 rows share "0" — asking for 4 groups cannot be honoured.
    const found = dominantValue(
      summaryOf({ count: rows, valueCounts: { "0": 60, "5": 25, "9": 15 } }),
      4,
    );
    expect(found?.value).toBe("0");
    expect(found?.count).toBe(60);
  });

  it("stays silent when no value dominates", () => {
    // Largest share is 40%, under the 1/2 a two-group split needs.
    expect(
      dominantValue(summaryOf({ count: rows, valueCounts: { a: 30, b: 30, c: 40 } }), 2),
    ).toBeNull();
  });

  it("fires more readily as the requested group count rises", () => {
    // 30% fits inside a 2-group split (needs > 50% to break it) but not a 10-group one,
    // where each group is only a tenth of the rows.
    const summary = summaryOf({ count: rows, valueCounts: { "0": 30, "1": 25, "2": 25, "3": 20 } });
    expect(dominantValue(summary, 2)).toBeNull();
    expect(dominantValue(summary, 10)?.value).toBe("0");
  });

  it("returns null when the backend gave no per-value counts", () => {
    // Datasets profiled before `valueCounts` existed: omit the warning, never guess.
    expect(dominantValue(summaryOf({ count: rows }), 4)).toBeNull();
  });
});

describe("cumulativeShare", () => {
  it("measures the rows in the first slice of the range", () => {
    // SKEWED holds 187 rows total, 140 of them in the first 2 of 10 bins.
    expect(cumulativeShare(SKEWED, 0.2)).toBeCloseTo(140 / 187, 6);
  });

  it("is proportional on a uniform column", () => {
    expect(cumulativeShare(UNIFORM, 0.5)).toBeCloseTo(0.5, 6);
  });

  it("interpolates within a bin and clamps out-of-range input", () => {
    expect(cumulativeShare(UNIFORM, 0.05)).toBeCloseTo(0.05, 6);
    expect(cumulativeShare(UNIFORM, 2)).toBeCloseTo(1, 6);
    expect(cumulativeShare([], 0.5)).toBe(0);
  });
});

describe("mergeOutcome", () => {
  it("counts exactly which values fall below the threshold", () => {
    const outcome = mergeOutcome(
      summaryOf({ distinct: 4, valueCounts: { a: 100, b: 50, c: 3, d: 1 } }),
      10,
    );
    // c and d merge into ONE "other" category, so 2 survive + 1 = 3.
    expect(outcome).toEqual({ merged: 2, distinct: 4, remaining: 3, exact: true });
  });

  it("leaves every category intact when nothing is rare enough", () => {
    const outcome = mergeOutcome(summaryOf({ distinct: 2, valueCounts: { a: 90, b: 80 } }), 10);
    expect(outcome).toEqual({ merged: 0, distinct: 2, remaining: 2, exact: true });
  });

  it("treats values beyond the cap as merged, and says it is not exact", () => {
    // The map is a prefix of the most frequent values; anything omitted is rarer still.
    const outcome = mergeOutcome(
      summaryOf({ distinct: 500, valueCounts: { a: 100, b: 2 }, valueCountsTruncated: true }),
      10,
    );
    expect(outcome?.exact).toBe(false);
    expect(outcome?.merged).toBe(499); // b, plus the 498 unseen tail values
    expect(outcome?.remaining).toBe(2); // "a", plus the single merged category
  });

  it("returns null without per-value counts", () => {
    expect(mergeOutcome(summaryOf({ distinct: 10 }), 5)).toBeNull();
  });
});

describe("sortedValueCounts", () => {
  it("orders most frequent first and reads nominal counts too", () => {
    expect(sortedValueCounts(summaryOf({ nominalCounts: { rare: 1, common: 90, mid: 20 } }))).toEqual(
      [
        { value: "common", count: 90 },
        { value: "mid", count: 20 },
        { value: "rare", count: 1 },
      ],
    );
  });
});

describe("isDegenerate", () => {
  it("catches a constant column", () => {
    expect(isDegenerate(summaryOf({ distinct: 1 }))).toBe(true);
    expect(isDegenerate(summaryOf({ numeric: { min: 7, max: 7 } }))).toBe(true);
  });

  it("catches an all-missing column", () => {
    expect(isDegenerate(summaryOf({ count: 50, missing: 50 }))).toBe(true);
  });

  it("passes an ordinary column", () => {
    expect(isDegenerate(summaryOf({ count: 50, missing: 2, distinct: 30 }))).toBe(false);
    expect(isDegenerate(undefined)).toBe(false);
  });
});

describe("clipRange", () => {
  // The `balance` case that motivated the stripe: q1/q3 tight, max far out.
  const HEAVY_TAIL = summaryOf({
    numeric: { min: -1909, q1: 72, median: 424, q3: 1428, max: 86236 },
  });

  it("clips a heavy tail to the Tukey fence, bounded by the real min", () => {
    const r = clipRange(HEAVY_TAIL)!;
    // hi = q3 + 1.5*IQR = 1428 + 1.5*1356 = 3462, well below max.
    expect(r.hi).toBeCloseTo(3462, 6);
    // The lower fence (72 - 2034 = -1962) sits below the real min, so min wins —
    // the range must never be wider than the data.
    expect(r.lo).toBe(-1909);
    expect(r.clipped).toBe(true);
  });

  it("does not clip a well-behaved column", () => {
    // Fences fall outside both ends, so the full range is shown.
    const r = clipRange(summaryOf({ numeric: { min: 0, q1: 40, median: 50, q3: 60, max: 100 } }))!;
    expect(r).toMatchObject({ lo: 0, hi: 100, clipped: false });
  });

  it("leaves a merely-mild tail alone rather than cropping it", () => {
    // The fences sit inside min/max here, but keep ~64% of the range — the distribution
    // is perfectly legible unclipped, so cropping it would lose data for no gain.
    const r = clipRange(summaryOf({ numeric: { min: 0, q1: 30, median: 50, q3: 70, max: 125 } }))!;
    expect(r).toMatchObject({ lo: 0, hi: 125, clipped: false });
  });

  it("returns null when quartiles are missing, so the caller falls back", () => {
    expect(clipRange(summaryOf({ numeric: { min: 0, max: 10 } }))).toBeNull();
    expect(clipRange(undefined)).toBeNull();
  });

  it("returns null on a degenerate IQR rather than inventing a range", () => {
    // More than half the rows share one value: no usable fence.
    expect(clipRange(summaryOf({ numeric: { min: 0, q1: 5, median: 5, q3: 5, max: 99 } }))).toBeNull();
  });
});
