/**
 * ColumnCard + its summary-backed helpers — the column-detail card now describes
 * the WHOLE dataset (from the WEKA summary + fetched histogram) rather than the
 * 10-row preview. These tests cover:
 *   - statsFromSummary / binsToBarRows (pure helpers)
 *   - ColumnCard rendering categorical bars from full-dataset nominalCounts
 *   - ColumnCard rendering the numeric finding from the summary + a mocked histogram
 *   - the preview path staying unchanged when no summary is passed
 */
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";

import type { AttributeSummary } from "@/api/datasets";
import type { Column, Fixture, PreviewRow } from "@/api/types";
import { renderWithProviders } from "@/test/renderWithProviders";

import { binsToBarRows, buildQualityModel, statsFromSummary } from "../explore-stats";

// Mock the histogram hook so the numeric card gets a deterministic full-dataset
// distribution without any network.
vi.mock("../useColumnHistogram", () => ({
  useColumnHistogram: (
    _datasetId: string | undefined,
    _attribute: string,
    enabled: boolean,
  ) => {
    if (!enabled) return { data: undefined, isLoading: false, isError: false };
    return {
      data: {
        attribute: "age",
        type: "numeric",
        missing: 0,
        bins: [
          { lo: 18, hi: 40, count: 20000 },
          { lo: 40, hi: 60, count: 18000 },
          { lo: 60, hi: 95, count: 7000 },
        ],
      },
      isLoading: false,
      isError: false,
    };
  },
}));

// Imported AFTER the mock so ColumnCard picks up the mocked hook.
const { ColumnCard } = await import("../ColumnCard");

const COLUMNS: Column[] = [
  { name: "age", type: "numeric" },
  { name: "contract", type: "categorical", values: ["monthly", "yearly", "legacy"] },
];

const FIXTURE: Fixture = {
  name: "bank-full.csv",
  size: "4 MB",
  rows: 45000,
  cols: 2,
  blurb: "",
  columns: COLUMNS,
  preview: [
    [30, "monthly"],
    [42, "yearly"],
  ],
};

const AGE_SUMMARY: AttributeSummary = {
  name: "age",
  type: "numeric",
  count: 45000,
  missing: 0,
  distinct: 70,
  numeric: { min: 18, max: 95, mean: 41, stdDev: 12, q1: 32, median: 40, q3: 50, outlierCount: 900 },
};

const CONTRACT_SUMMARY: AttributeSummary = {
  name: "contract",
  type: "nominal",
  count: 45000,
  missing: 0,
  distinct: 3,
  nominalCounts: { monthly: 30000, yearly: 14900, legacy: 100 },
};

const SUMMARY: AttributeSummary[] = [AGE_SUMMARY, CONTRACT_SUMMARY];

function renderCard(col: Column, colIndex: number, summary?: AttributeSummary) {
  const quality = buildQualityModel(FIXTURE, FIXTURE.preview, summary ? SUMMARY : undefined);
  const rows: PreviewRow[] = FIXTURE.preview;
  return renderWithProviders(
    <ColumnCard
      col={col}
      colIndex={colIndex}
      rows={rows}
      fixture={FIXTURE}
      targetCtx={{ resolvable: true, targetColName: null }}
      quality={quality}
      summary={summary}
      datasetId={summary ? "ds1" : undefined}
    />,
  );
}

describe("statsFromSummary", () => {
  it("builds NumericStats from the full-dataset summary aggregates", () => {
    const s = statsFromSummary(AGE_SUMMARY)!;
    expect(s).not.toBeNull();
    expect(s.min).toBe(18);
    expect(s.max).toBe(95);
    expect(s.q1).toBe(32);
    expect(s.med).toBe(40);
    expect(s.q3).toBe(50);
    expect(s.n).toBe(45000);
    expect(s.outliers).toBe(900);
    expect(s.nums).toEqual([]); // raw values not needed for the finding
  });

  it("returns null when the numeric block lacks quartiles", () => {
    expect(statsFromSummary({ name: "x", type: "numeric", numeric: { min: 1, max: 9 } })).toBeNull();
  });
});

describe("binsToBarRows", () => {
  it("maps histogram bins to bar rows with lo–hi labels and counts", () => {
    const rows = binsToBarRows([
      { lo: 0, hi: 10, count: 5 },
      { lo: 10, hi: 20, count: 8 },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].count).toBe(5);
    expect(rows[1].count).toBe(8);
    // integer-bounded, wide bins → "lo–hi" range labels
    expect(String(rows[0].label)).toContain("–");
  });
});

describe("ColumnCard — full-dataset (summary) path", () => {
  it("renders categorical bar percentages from full-dataset nominalCounts", () => {
    renderCard(COLUMNS[1], 1, CONTRACT_SUMMARY);
    // monthly = 30000 / 45000 ≈ 67%, from the summary — NOT the 2 preview rows.
    expect(screen.getByText("67%")).toBeTruthy();
    expect(screen.getByText("monthly")).toBeTruthy();
  });

  it("renders the numeric finding from the summary and the fetched histogram bars", () => {
    renderCard(COLUMNS[0], 0, AGE_SUMMARY);
    // median 40 and range 18–95 come from the summary, not the preview.
    expect(screen.getByText(/median 40/)).toBeTruthy();
    expect(screen.getByText(/18–95/)).toBeTruthy();
  });
});

describe("ColumnCard — preview path unchanged when no summary", () => {
  it("does not throw and renders a card without a summary", () => {
    const { container } = renderCard(COLUMNS[0], 0);
    expect(container.querySelector(".xp-card")).toBeTruthy();
  });
});
