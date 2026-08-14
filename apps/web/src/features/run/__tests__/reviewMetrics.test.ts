/**
 * Pure derivations for the Run results page: per-class metrics straight from a
 * confusion matrix, the learning-curve read, and the majority-share helper.
 */
import { describe, expect, it } from "vitest";

import type { CvVariation } from "@/api/types";

import {
  LOWER_IS_BETTER,
  OVERFIT_GAP_ABS,
  formatScore,
  generalizesBand,
  isPercentMetric,
  learningCurveRead,
  lowerIsBetter,
  majorityShare,
  metricInline,
  metricLabel,
  perClassMetrics,
  signedDelta,
  verdictBand,
} from "../reviewMetrics";

describe("metricLabel", () => {
  it("maps known ids to friendly labels", () => {
    expect(metricLabel("f1")).toBe("Weighted F1");
    expect(metricLabel("accuracy")).toBe("Accuracy");
    expect(metricLabel("kappa")).toBe("Cohen's kappa");
    expect(metricLabel("rmse")).toBe("RMSE");
    expect(metricLabel("mae")).toBe("MAE");
    expect(metricLabel("correlation")).toBe("Correlation coefficient");
  });

  it("falls back to the raw id for an unknown metric", () => {
    expect(metricLabel("something-new")).toBe("something-new");
  });
});

describe("lowerIsBetter", () => {
  it("is true only for the regression error metrics", () => {
    expect(lowerIsBetter("rmse")).toBe(true);
    expect(lowerIsBetter("mae")).toBe(true);
  });

  it("is false for score-style metrics and unknown ids (higher-is-better default)", () => {
    for (const m of ["accuracy", "f1", "kappa", "correlation", "something-new"]) {
      expect(lowerIsBetter(m)).toBe(false);
    }
  });

  it("mirrors the LOWER_IS_BETTER set", () => {
    expect([...LOWER_IS_BETTER].sort()).toEqual(["mae", "rmse"]);
  });
});

describe("metricInline", () => {
  it("lowercases the ordinary words but preserves the initialisms", () => {
    expect(metricInline("accuracy")).toBe("accuracy");
    expect(metricInline("f1")).toBe("weighted F1");
    expect(metricInline("rmse")).toBe("RMSE");
    expect(metricInline("mae")).toBe("MAE");
    expect(metricInline("correlation")).toBe("correlation");
    expect(metricInline("kappa")).toBe("Cohen's kappa");
  });

  it("falls back to the raw id for an unknown metric", () => {
    expect(metricInline("something-new")).toBe("something-new");
  });
});

describe("isPercentMetric", () => {
  it("is true for the metrics that are genuinely proportions", () => {
    expect(isPercentMetric("accuracy")).toBe(true);
    expect(isPercentMetric("f1")).toBe(true);
  });

  it("is false for kappa and correlation, which are bounded but not proportions", () => {
    // Both run to -1 and neither is a share of rows: "72% agreement" misstates a kappa.
    expect(isPercentMetric("kappa")).toBe(false);
    expect(isPercentMetric("correlation")).toBe(false);
  });

  it("is false for the unbounded error metrics and unknown ids", () => {
    for (const m of ["rmse", "mae", "something-new"]) {
      expect(isPercentMetric(m)).toBe(false);
    }
  });
});

/** A steady, non-memorising 5-fold block: accuracy ~0.90, tight spread, small train gap. */
const CV = (over: Partial<CvVariation> = {}): CvVariation => ({
  metric: "accuracy",
  folds: 5,
  scores: [0.899, 0.902, 0.905, 0.898, 0.906],
  mean: 0.902,
  std: 0.003,
  min: 0.898,
  max: 0.906,
  trainMean: 0.914,
  gap: 0.012,
  ...over,
});

describe("generalizesBand", () => {
  it("reads a small gap with a tight spread as yes", () => {
    expect(generalizesBand(CV())).toBe("yes");
  });

  it("reads a wide train-vs-CV gap as no", () => {
    expect(generalizesBand(CV({ trainMean: 0.99, gap: 0.088 }))).toBe("no");
  });

  it("downgrades a steady verdict to mostly when the folds disagree", () => {
    // sd 0.06 on a mean of 0.902 is ~6.6% relative — cvBand's "some" band.
    expect(generalizesBand(CV({ std: 0.06, min: 0.82, max: 0.97 }))).toBe("mostly");
  });

  it("never lets fold spread alone reach no — instability is a caveat, not memorisation", () => {
    // Wildly unstable but with no train-vs-CV gap: the model is not memorising, so the
    // honest read is a qualified yes, not a flat no.
    expect(generalizesBand(CV({ std: 0.35, min: 0.4, max: 0.99 }))).toBe("mostly");
  });

  it("sits on the same threshold as the backend's overfitting answer", () => {
    // Paired with model_card_service._OVERFIT_GAP_THRESHOLD so the /run page and the Model
    // Card modal cannot disagree about the same run.
    expect(OVERFIT_GAP_ABS).toBe(0.05);
    expect(generalizesBand(CV({ gap: OVERFIT_GAP_ABS }))).toBe("no");
    expect(generalizesBand(CV({ gap: OVERFIT_GAP_ABS - 0.001 }))).not.toBe("no");
  });

  it("reads a missing gap as unknown rather than assuming the best", () => {
    // Runs predating the per-fold resubstitution pass have the block without these keys.
    expect(generalizesBand(CV({ gap: undefined }))).toBe("unknown");
    expect(generalizesBand(CV({ trainMean: undefined, gap: undefined }))).toBe("unknown");
  });

  it("reads an absent fold block as unknown", () => {
    expect(generalizesBand(null)).toBe("unknown");
    expect(generalizesBand(undefined)).toBe("unknown");
  });

  it("degrades non-finite inputs to unknown rather than NaN-comparing to a verdict", () => {
    expect(generalizesBand(CV({ gap: Number.NaN }))).toBe("unknown");
    expect(generalizesBand(CV({ mean: Number.NaN }))).toBe("unknown");
    expect(generalizesBand(CV({ std: Number.POSITIVE_INFINITY }))).toBe("unknown");
  });

  it("applies the same gap rule to an error metric, which is pre-sign-corrected upstream", () => {
    // WEKA emits `gap` as (mean - trainMean) for rmse, so positive still means "better on
    // seen data" and the threshold reads identically here.
    expect(generalizesBand(CV({ metric: "rmse", mean: 4.1, std: 0.05, gap: 0.9 }))).toBe("no");
    expect(generalizesBand(CV({ metric: "rmse", mean: 4.1, std: 0.05, gap: 0.01 }))).toBe("yes");
  });
});

describe("verdictBand", () => {
  it("reads a clear win as yes", () => {
    expect(verdictBand(0.905, 0.883, "accuracy")).toBe("yes");
  });

  it("reads a hairline win as barely", () => {
    expect(verdictBand(0.884, 0.883, "accuracy")).toBe("barely");
  });

  it("reads a clear loss as no", () => {
    expect(verdictBand(0.871, 0.883, "accuracy")).toBe("no");
  });

  it("reads a hairline LOSS as barely, not no", () => {
    // The barely check runs before the sign check: at this gap the ordering of the two
    // models is not a real finding either way, so "too close to call" is the honest read.
    expect(verdictBand(0.8825, 0.883, "accuracy")).toBe("barely");
  });

  it("inverts the direction for lower-is-better metrics", () => {
    expect(verdictBand(3.2, 4.1, "rmse")).toBe("yes");
    expect(verdictBand(4.5, 4.1, "rmse")).toBe("no");
    expect(verdictBand(4.1, 4.1, "mae")).toBe("barely");
  });

  it("falls back to an absolute comparison when the baseline is 0", () => {
    expect(verdictBand(0.5, 0, "accuracy")).toBe("yes");
    expect(verdictBand(0.005, 0, "accuracy")).toBe("barely");
  });

  it("treats an unknown metric as higher-is-better", () => {
    expect(verdictBand(0.9, 0.8, "something-new")).toBe("yes");
    expect(verdictBand(0.8, 0.9, "something-new")).toBe("no");
  });

  it("degrades non-finite inputs to no rather than a false yes", () => {
    expect(verdictBand(NaN, 0.883, "accuracy")).toBe("no");
    expect(verdictBand(0.905, NaN, "accuracy")).toBe("no");
    expect(verdictBand(Infinity, 0.883, "accuracy")).toBe("no");
  });
});

describe("signedDelta", () => {
  it("always carries an explicit sign", () => {
    expect(signedDelta(0.905, 0.883)).toBe("+0.022");
    expect(signedDelta(3.2, 4.1)).toBe("-0.900");
    expect(signedDelta(0.883, 0.883)).toBe("+0.000");
  });

  it("is NOT direction-corrected — an rmse improvement reads negative", () => {
    // Which is exactly why the copy using it states the direction alongside.
    expect(signedDelta(1.2, 2.0)).toBe("-0.800");
  });
});

describe("formatScore", () => {
  it("gives beginners a percentage for the metrics that are proportions", () => {
    expect(formatScore(0.905, "accuracy", "beginner")).toBe("90.5%");
    expect(formatScore(0.874, "f1", "beginner")).toBe("87.4%");
  });

  it("keeps decimals for beginners on metrics a percentage would misstate", () => {
    expect(formatScore(0.72, "kappa", "beginner")).toBe("0.720");
    expect(formatScore(3.2, "rmse", "beginner")).toBe("3.200");
    expect(formatScore(1.2, "mae", "beginner")).toBe("1.200");
    expect(formatScore(0.65, "correlation", "beginner")).toBe("0.650");
  });

  it("keeps decimals for every metric above the beginner register", () => {
    expect(formatScore(0.905, "accuracy", "intermediate")).toBe("0.905");
    expect(formatScore(0.905, "accuracy", "advanced")).toBe("0.905");
  });

  it("holds the percentage to one decimal place", () => {
    // A second digit is precision the hold-out cannot support. 0.90567 would be "90.567%"
    // unrounded; the ".5" case below lands where binary floating point puts it (90.54999…),
    // which is why the assertion is 90.5 and not a hand-computed 90.6.
    expect(formatScore(0.90567, "accuracy", "beginner")).toBe("90.6%");
    expect(formatScore(0.9055, "accuracy", "beginner")).toBe("90.5%");
    expect(formatScore(0.883, "accuracy", "beginner")).toBe("88.3%");
  });
});

describe("perClassMetrics", () => {
  it("computes precision/recall/F1/support per class from a binary matrix", () => {
    const m = perClassMetrics(
      [
        [38939, 983],
        [3279, 2010],
      ],
      ["no", "yes"],
    );
    expect(m).toHaveLength(2);

    const no = m[0];
    expect(no.label).toBe("no");
    expect(no.support).toBe(39922);
    expect(no.precision).toBeCloseTo(38939 / (38939 + 3279), 5);
    expect(no.recall).toBeCloseTo(38939 / 39922, 5);

    const yes = m[1];
    expect(yes.label).toBe("yes");
    expect(yes.support).toBe(5289);
    expect(yes.precision).toBeCloseTo(2010 / (983 + 2010), 5);
    expect(yes.recall).toBeCloseTo(2010 / 5289, 5);
    expect(yes.f1).toBeCloseTo(
      (2 * yes.precision * yes.recall) / (yes.precision + yes.recall),
      5,
    );
  });

  it("degrades zero-denominator cases to 0 rather than NaN", () => {
    // The model never predicts "yes" (baseline behaviour): precision undefined → 0.
    const m = perClassMetrics(
      [
        [100, 0],
        [10, 0],
      ],
      ["no", "yes"],
    );
    expect(m[1].precision).toBe(0);
    expect(m[1].recall).toBe(0);
    expect(m[1].f1).toBe(0);
  });
});

describe("learningCurveRead", () => {
  const pt = (fraction: number, metric: number) => ({ fraction, trainSize: 100, metric });

  it("reads a still-rising curve as wanting more data", () => {
    expect(learningCurveRead([pt(0.5, 0.8), pt(1, 0.88)], "accuracy")).toMatch(/still rising/);
  });

  it("reads a flat curve as plateaued", () => {
    expect(learningCurveRead([pt(0.5, 0.9161), pt(1, 0.9055)], "accuracy")).toMatch(
      /plateaued/,
    );
  });

  it("inverts the direction for lower-is-better metrics", () => {
    // rmse falling by more than 0.02 = still improving.
    expect(learningCurveRead([pt(0.5, 1.2), pt(1, 1.0)], "rmse")).toMatch(/still rising/);
  });

  it("returns null when the curve is missing or too short", () => {
    expect(learningCurveRead(null, "accuracy")).toBeNull();
    expect(learningCurveRead([pt(1, 0.9)], "accuracy")).toBeNull();
  });
});

describe("majorityShare", () => {
  it("returns the biggest class and its share", () => {
    const m = majorityShare({ no: 39922, yes: 5289 });
    expect(m?.label).toBe("no");
    expect(m?.share).toBeCloseTo(39922 / 45211, 5);
  });

  it("returns null for missing or empty distributions", () => {
    expect(majorityShare(null)).toBeNull();
    expect(majorityShare({})).toBeNull();
  });
});
