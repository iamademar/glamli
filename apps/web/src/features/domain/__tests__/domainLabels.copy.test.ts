/**
 * Unit tests for the column-modal's tier-varied explanatory copy (`domainLabels.ts`).
 *
 * The point of this copy is that EVERY tier gets an explanation, in its own register — not
 * that beginners get one and advanced users get nothing. So the tests assert the three
 * registers are genuinely distinct rather than one string reused.
 */
import { describe, expect, it } from "vitest";

import type { MlExpertise } from "@/api/auth";
import {
  BINNING_PRIMER,
  tierOf,
} from "../domainLabels";

const TIERS: MlExpertise[] = ["beginner", "intermediate", "advanced"];

describe("tierOf", () => {
  it("passes through the two explicit non-beginner tiers", () => {
    expect(tierOf("advanced")).toBe("advanced");
    expect(tierOf("intermediate")).toBe("intermediate");
  });

  it("falls back to beginner for anything unrecognised", () => {
    // An absent/garbage expertise must land on the fullest explanation, never the terse one.
    expect(tierOf(undefined)).toBe("beginner");
    expect(tierOf("")).toBe("beginner");
    expect(tierOf("expert")).toBe("beginner");
  });
});

describe("tier-varied copy", () => {
  it("gives every tier a non-empty binning primer", () => {
    for (const tier of TIERS) expect(BINNING_PRIMER[tier].length).toBeGreaterThan(0);
  });

  it("writes three genuinely distinct registers, not one string reused", () => {
    expect(new Set(TIERS.map((t) => BINNING_PRIMER[t])).size).toBe(3);
  });

  it("keeps the plain register free of the WEKA term 'bin'", () => {
    // `groupWord` says beginners/intermediates read "groups"; the primer must agree.
    expect(BINNING_PRIMER.beginner).not.toMatch(/\bbins?\b/i);
    expect(BINNING_PRIMER.intermediate).not.toMatch(/\bbins?\b/i);
    expect(BINNING_PRIMER.advanced).toMatch(/\bbins?\b/i);
  });

  it("gets shorter as expertise rises", () => {
    expect(BINNING_PRIMER.beginner.length).toBeGreaterThan(BINNING_PRIMER.advanced.length);
  });
});
