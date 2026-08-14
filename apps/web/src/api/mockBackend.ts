/**
 * Mock backend — promisified wrappers over the mock helpers, with artificial
 * latency so the UI exercises loading states. In slices 05/09/10 each function
 * here is replaced by a real call in api/client.ts; the calling hooks don't
 * change shape.
 */
import { generateFullRows } from "@/mocks/preview";
import { applyFilterRules, type MockFilterResult } from "@/features/explore/filter-rules";
import type { FilterMode, FilterRule } from "@/api/datasets";
import type { PreviewRow } from "@/api/types";

function delay<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

/** The full (synthesized) row set for the Explore viewer. */
export async function fetchExploreRows(fileName: string): Promise<PreviewRow[]> {
  // generateFullRows is pure + lazy; wrap with a small delay for the loading UI.
  return delay(generateFullRows(fileName), 250);
}

/**
 * The mock counterpart of POST /datasets/{id}/filter: evaluate the rules over
 * the rows already on screen (see filter-rules.ts for why we never regenerate).
 */
export async function fetchFilteredRows(
  rows: PreviewRow[],
  columnNames: string[],
  missingMask: boolean[][],
  rules: FilterRule[],
  mode: FilterMode,
): Promise<MockFilterResult> {
  return delay(applyFilterRules(rows, columnNames, missingMask, rules, mode), 250);
}
