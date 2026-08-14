/**
 * Filtered-rows query for the Data Preview tab. Mirrors useExploreData's
 * real-vs-mock branch: a real WEKA-backed dataset (datasetId present) goes to
 * POST /datasets/{id}/filter; a mock fixture evaluates the same semantics over
 * the rows already fetched (see filter-rules.ts). Gated on an explicitly
 * applied filter — the panel's Apply sets it, Clear nulls it.
 */
import { keepPreviousData, useQuery, type UseQueryResult } from "@tanstack/react-query";

import {
  FILTER_RESULT_LIMIT,
  filterDatasetRows,
  type DatasetFilterResult,
  type FilterMode,
  type FilterRule,
} from "@/api/datasets";
import { fetchFilteredRows } from "@/api/mockBackend";
import type { Column, PreviewRow } from "@/api/types";

export interface AppliedFilter {
  rules: FilterRule[];
  mode: FilterMode;
}

interface MockContext {
  rows: PreviewRow[];
  columns: Column[];
  missingMask: boolean[][];
}

export function useFilteredRows(
  datasetId: string | undefined,
  applied: AppliedFilter | null,
  mock: MockContext,
): UseQueryResult<DatasetFilterResult, Error> {
  return useQuery<DatasetFilterResult, Error>({
    queryKey: ["explore-filter", datasetId ?? "mock", applied],
    queryFn: async (): Promise<DatasetFilterResult> => {
      if (!applied) throw new Error("no filter applied");
      if (datasetId) {
        return filterDatasetRows(datasetId, applied.rules, applied.mode, FILTER_RESULT_LIMIT);
      }
      const result = await fetchFilteredRows(
        mock.rows,
        mock.columns.map((c) => c.name),
        mock.missingMask,
        applied.rules,
        applied.mode,
      );
      return { ...result, columns: mock.columns };
    },
    enabled: applied !== null && applied.rules.length > 0,
    staleTime: Infinity,
    // Keep the previous result on screen while a re-apply is fetching.
    placeholderData: keepPreviousData,
  });
}
