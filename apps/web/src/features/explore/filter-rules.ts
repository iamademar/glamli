/**
 * Client-side filter evaluation for mock/fixture datasets — the same rule
 * semantics the backend compiles into a WEKA SubsetByExpression (verified
 * against weka-dev 3.9.6):
 *
 * - comparisons (eq/gt/…/is) never match a missing cell;
 * - neq/is_not are pure negations, so they DO match missing cells (WEKA has no
 *   `!=`; the backend emits `not (ATTi = v)` and missing makes the inner
 *   comparison false);
 * - nominal equality is exact and case-sensitive.
 *
 * Mock fixtures mark missing cells via the seeded missingMask in
 * buildQualityModel (the cell still holds a value), so the mask is an input
 * here; null/empty cells are treated as missing too for real-profile rows.
 */
import type { FilteredCell, FilterMode, FilterRule } from "@/api/datasets";
import { FILTER_RESULT_LIMIT } from "@/api/datasets";
import type { PreviewRow } from "@/api/types";

export interface MockFilterResult {
  matchCount: number;
  totalCount: number;
  sampled: boolean;
  rows: FilteredCell[][];
}

function isMissing(cell: FilteredCell | undefined, masked: boolean): boolean {
  return masked || cell === null || cell === undefined || String(cell).trim() === "";
}

function ruleMatches(
  rule: FilterRule,
  cell: FilteredCell | undefined,
  masked: boolean,
): boolean {
  const missing = isMissing(cell, masked);
  switch (rule.operator) {
    case "is_missing":
      return missing;
    case "not_missing":
      return !missing;
    case "neq":
      return !ruleMatches({ ...rule, operator: "eq" }, cell, masked);
    case "is_not":
      return !ruleMatches({ ...rule, operator: "is" }, cell, masked);
    case "is":
      return !missing && String(cell) === String(rule.value ?? "");
    default: {
      // Numeric comparisons: false on missing or non-numeric values.
      if (missing) return false;
      const left = Number(cell);
      const right = Number(rule.value);
      if (Number.isNaN(left) || Number.isNaN(right)) return false;
      switch (rule.operator) {
        case "eq":
          return left === right;
        case "gt":
          return left > right;
        case "gte":
          return left >= right;
        case "lt":
          return left < right;
        case "lte":
          return left <= right;
        default:
          return false;
      }
    }
  }
}

/**
 * Apply the rules over already-fetched rows (never regenerate: mock rows past
 * the fixture preview are randomly synthesized, so a second generation would
 * filter different data than what's on screen). Matching rows come back in
 * original order; masked-missing cells are nulled so they render as `—` like
 * real WEKA output.
 */
export function applyFilterRules(
  rows: PreviewRow[],
  columnNames: string[],
  missingMask: boolean[][],
  rules: FilterRule[],
  mode: FilterMode,
  limit: number = FILTER_RESULT_LIMIT,
): MockFilterResult {
  const colIndex = new Map(columnNames.map((name, i) => [name, i]));

  const matches: FilteredCell[][] = [];
  let matchCount = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const test = (rule: FilterRule): boolean => {
      const ci = colIndex.get(rule.column);
      if (ci === undefined) return false;
      return ruleMatches(rule, row[ci], missingMask[r]?.[ci] ?? false);
    };
    const matched = mode === "all" ? rules.every(test) : rules.some(test);
    if (!matched) continue;
    matchCount++;
    if (matches.length < limit) {
      matches.push(
        row.map((cell, ci) => (isMissing(cell, missingMask[r]?.[ci] ?? false) ? null : cell)),
      );
    }
  }

  return {
    matchCount,
    totalCount: rows.length,
    sampled: matchCount > matches.length,
    rows: matches,
  };
}
