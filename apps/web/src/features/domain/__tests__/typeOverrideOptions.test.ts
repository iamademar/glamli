/**
 * Unit tests for the type-override option helpers (`columnTypes.ts`).
 *
 * These guard the two rules that keep the frontend from sending the backend a
 * combination it rejects — scoping options to the type that owns them, and never
 * pairing a bin count with the supervised discretiser (which has no `-B` at all and
 * fails with "Illegal options" if given one).
 */
import { describe, expect, it } from "vitest";

import { BINNED, defaultBinStrategy, overrideOptionsFor } from "../columnTypes";

describe("overrideOptionsFor", () => {
  it("returns nothing when there is no override or no options", () => {
    expect(overrideOptionsFor(undefined, { bins: 5 })).toEqual({});
    expect(overrideOptionsFor(BINNED, undefined)).toEqual({});
  });

  it("keeps binning fields for a binned cast", () => {
    expect(
      overrideOptionsFor(BINNED, { bins: 7, binStrategy: "width", binAuto: false }),
    ).toEqual({ bins: 7, binStrategy: "width", binAuto: false });
  });

  it("drops the bin count and auto flag for the supervised strategy", () => {
    // supervised.attribute.Discretize has no -B/-O; sending either is an error.
    expect(
      overrideOptionsFor(BINNED, { bins: 7, binAuto: true, binStrategy: "supervised" }),
    ).toEqual({ binStrategy: "supervised" });
  });

  it("drops the auto flag for equal-size bins", () => {
    // -O is equal-width only, so it is meaningless alongside -F.
    expect(overrideOptionsFor(BINNED, { bins: 4, binAuto: true, binStrategy: "freq" })).toEqual({
      bins: 4,
      binStrategy: "freq",
    });
  });

  it("keeps only mergeMin for a plain categories cast", () => {
    expect(
      overrideOptionsFor("nominal", { mergeMin: 20, bins: 9, binStrategy: "freq" }),
    ).toEqual({ mergeMin: 20 });
  });

  it("drops binning options when the column is no longer binned", () => {
    // Switching type must not carry stale settings into the persisted spec.
    expect(overrideOptionsFor("nominal", { bins: 9, binStrategy: "freq" })).toEqual({});
    expect(overrideOptionsFor(BINNED, { mergeMin: 20 })).toEqual({});
  });

  it("omits keys the user never set, so the backend keeps its defaults", () => {
    expect(overrideOptionsFor(BINNED, {})).toEqual({});
  });
});

describe("defaultBinStrategy", () => {
  it("gives advanced users WEKA's own equal-width default", () => {
    expect(defaultBinStrategy("advanced")).toBe("width");
  });

  it("gives everyone else equal-size, which is safer on skewed columns", () => {
    expect(defaultBinStrategy("beginner")).toBe("freq");
    expect(defaultBinStrategy("intermediate")).toBe("freq");
    expect(defaultBinStrategy(undefined)).toBe("freq");
  });
});
