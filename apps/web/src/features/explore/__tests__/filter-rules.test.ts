/**
 * The mock filter evaluator must mirror the WEKA SubsetByExpression semantics
 * the backend emits (verified against weka-dev 3.9.6) — most importantly that
 * comparisons never match missing cells while neq/is_not (pure negations) do.
 */
import { describe, expect, it } from "vitest";

import type { FilterRule } from "@/api/datasets";
import type { PreviewRow } from "@/api/types";

import { applyFilterRules } from "../filter-rules";

const COLS = ["age", "job"];
const ROWS: PreviewRow[] = [
  [25, "admin."],
  [40, "technician"],
  [60, "admin."],
  [33, "services"],
];
const NO_MASK = ROWS.map(() => [false, false]);

function run(rules: FilterRule[], mode: "all" | "any" = "all", mask = NO_MASK, rows = ROWS) {
  return applyFilterRules(rows, COLS, mask, rules, mode);
}

describe("applyFilterRules", () => {
  it("evaluates numeric comparisons", () => {
    expect(run([{ column: "age", operator: "gte", value: 33 }]).matchCount).toBe(3);
    expect(run([{ column: "age", operator: "lt", value: 33 }]).matchCount).toBe(1);
    expect(run([{ column: "age", operator: "eq", value: 40 }]).matchCount).toBe(1);
    expect(run([{ column: "age", operator: "neq", value: 40 }]).matchCount).toBe(3);
  });

  it("nominal equality is exact and case-sensitive", () => {
    expect(run([{ column: "job", operator: "is", value: "admin." }]).matchCount).toBe(2);
    expect(run([{ column: "job", operator: "is", value: "ADMIN." }]).matchCount).toBe(0);
    expect(run([{ column: "job", operator: "is_not", value: "admin." }]).matchCount).toBe(2);
  });

  it("all requires every rule; any requires one", () => {
    const rules: FilterRule[] = [
      { column: "age", operator: "gte", value: 33 },
      { column: "job", operator: "is", value: "admin." },
    ];
    expect(run(rules, "all").matchCount).toBe(1); // only the 60/admin. row
    expect(run(rules, "any").matchCount).toBe(4); // 25/admin. joins via the job rule
  });

  it("mask-marked cells are missing: comparisons skip them, negations include them", () => {
    const mask = [
      [true, false], // age of row 0 is "missing" even though the cell holds 25
      [false, false],
      [false, false],
      [false, false],
    ];
    expect(run([{ column: "age", operator: "lt", value: 30 }], "all", mask).matchCount).toBe(0);
    // neq is `not (=)` — missing makes the inner comparison false, so it matches.
    expect(run([{ column: "age", operator: "neq", value: 40 }], "all", mask).matchCount).toBe(3);
    expect(run([{ column: "age", operator: "is_missing" }], "all", mask).matchCount).toBe(1);
    expect(run([{ column: "age", operator: "not_missing" }], "all", mask).matchCount).toBe(3);
  });

  it("null and empty cells count as missing and render as null in results", () => {
    const rows: PreviewRow[] = [
      [25, ""],
      [40, "technician"],
    ];
    const result = applyFilterRules(
      rows,
      COLS,
      rows.map(() => [false, false]),
      [{ column: "age", operator: "gte", value: 0 }],
      "all",
    );
    expect(result.matchCount).toBe(2);
    expect(result.rows[0]).toEqual([25, null]); // empty string → null (renders as —)
  });

  it("non-numeric cells never match numeric comparisons", () => {
    expect(run([{ column: "job", operator: "gt", value: 1 }]).matchCount).toBe(0);
  });

  it("unknown columns never match", () => {
    expect(run([{ column: "nope", operator: "gte", value: 1 }]).matchCount).toBe(0);
  });

  it("caps returned rows at the limit, keeps original order, reports sampled", () => {
    const many: PreviewRow[] = Array.from({ length: 80 }, (_, i) => [i, "x"]);
    const result = applyFilterRules(
      many,
      COLS,
      many.map(() => [false, false]),
      [{ column: "age", operator: "gte", value: 0 }],
      "all",
      50,
    );
    expect(result.matchCount).toBe(80);
    expect(result.totalCount).toBe(80);
    expect(result.rows.length).toBe(50);
    expect(result.sampled).toBe(true);
    expect(result.rows[0][0]).toBe(0); // original order preserved
    expect(result.rows[49][0]).toBe(49);
  });
});
