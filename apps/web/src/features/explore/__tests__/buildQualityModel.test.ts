/**
 * buildQualityModel — the file-level quality model behind the Overview tab.
 *
 * Two paths:
 *  - a real upload passes the full-dataset WEKA `summary` → counts, kind, rareValue,
 *    and nRows come from the whole dataset (NOT the 10-row preview);
 *  - a mock fixture passes no summary → the original preview-derived path runs.
 */
import { describe, expect, it } from "vitest";

import type { AttributeSummary } from "@/api/datasets";
import type { Column, Fixture, PreviewRow } from "@/api/types";

import { buildQualityModel } from "../explore-stats";

// A tiny fixture: one numeric column, one categorical. `rows` is the real total
// (45,000) while `preview` carries only 3 sample rows — the gap the change closes.
const COLUMNS: Column[] = [
  { name: "age", type: "numeric" },
  { name: "contract", type: "categorical", values: ["monthly", "yearly"] },
];

const PREVIEW: PreviewRow[] = [
  [30, "monthly"],
  [42, "yearly"],
  [51, "monthly"],
];

const FIXTURE: Fixture = {
  name: "bank-full.csv",
  size: "4 MB",
  rows: 45000, // full dataset row count
  cols: 2,
  blurb: "",
  columns: COLUMNS,
  preview: PREVIEW,
};

// Full-dataset summary: 1,204 missing + 900 outliers in `age`; `contract` has a
// rare value ("legacy" at ~0.2% share) so rareValue should fire.
const SUMMARY: AttributeSummary[] = [
  {
    name: "age",
    type: "numeric",
    count: 45000,
    missing: 1204,
    distinct: 70,
    numeric: { min: 18, max: 95, mean: 41, stdDev: 12, q1: 32, median: 40, q3: 50, outlierCount: 900 },
  },
  {
    name: "contract",
    type: "nominal",
    count: 45000,
    missing: 0,
    distinct: 3,
    nominalCounts: { monthly: 30000, yearly: 14900, legacy: 100 },
  },
];

describe("buildQualityModel — full-dataset (summary) path", () => {
  it("sources counts, totals, and nRows from the summary, not the preview", () => {
    const q = buildQualityModel(FIXTURE, PREVIEW, SUMMARY);

    expect(q.nRows).toBe(45000); // real total, not preview length (3)

    const age = q.perCol.find((c) => c.name === "age")!;
    expect(age.missingCount).toBe(1204); // full dataset, not the 3 preview rows
    expect(age.outlierCount).toBe(900); // from the new Java outlierCount field
    expect(age.kind).toBe("numeric");

    expect(q.totalMissing).toBe(1204);
    expect(q.totalOutliers).toBe(900);
  });

  it("flags a rare categorical value from full-dataset nominal shares", () => {
    const q = buildQualityModel(FIXTURE, PREVIEW, SUMMARY);
    const contract = q.perCol.find((c) => c.name === "contract")!;
    expect(contract.rareValue).toBe(true); // "legacy" ≈ 0.2% share < 1%
  });

  it("still builds preview-scoped masks (for the Data Preview / Visualization tabs)", () => {
    const q = buildQualityModel(FIXTURE, PREVIEW, SUMMARY);
    // One mask row per PREVIEW row — masks stay sample-scoped by design.
    expect(q.missingMask.length).toBe(PREVIEW.length);
    expect(q.outlierMask.length).toBe(PREVIEW.length);
  });
});

describe("buildQualityModel — preview path (no summary) unchanged", () => {
  it("derives nRows and counts from the preview when no summary is given", () => {
    const q = buildQualityModel(FIXTURE, PREVIEW);
    expect(q.nRows).toBe(PREVIEW.length); // 3 — preview-scoped
    // No summary → no injected missing/outliers for this plain fixture.
    expect(q.totalMissing).toBe(0);
    expect(q.perCol.find((c) => c.name === "age")!.missingCount).toBe(0);
  });
});
