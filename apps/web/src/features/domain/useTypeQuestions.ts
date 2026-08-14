/**
 * Type-tab follow-up questions hook (Domain column modal).
 *
 * Fetches LLM-generated questions about ONE column at ONE effective type — the controls
 * that cast puts on screen (the binning strategy and group table, the rare-value merge,
 * or the plain numeric stats). Cached per `(dataset, column, type)`, so:
 *   - switching the type dropdown generates a new set (that's the point);
 *   - changing the strategy, bin count or merge threshold does NOT refetch, so the pills
 *     never churn while a slider is being dragged;
 *   - returning to a type already seen is an instant cache hit.
 *
 * `enabled` gates the call on the Type tab actually being open, so a user who only reads
 * the Model tab spends nothing. For mock/fixture files (no `datasetId`) — or with no
 * active session — it stays disabled and the row simply renders no pills, matching
 * `useExploreQuestions`.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { requestTypeQuestions } from "@/api/typeQuestions";
import { useSessionStore } from "@/store/sessionStore";

export function useTypeQuestions(input: {
  datasetId?: string;
  columnName: string;
  /** The column's effective type — its override if set, else its detected type. */
  wekaType?: string;
  /** False until the Type tab is open, so nothing is fetched before then. */
  enabled: boolean;
}): UseQueryResult<string[], Error> {
  const { datasetId, columnName, wekaType, enabled } = input;
  const studySessionId = useSessionStore((s) => s.studySessionId);

  return useQuery<string[], Error>({
    queryKey: ["type-questions", datasetId ?? "mock", columnName, wekaType ?? ""],
    queryFn: async (): Promise<string[]> => {
      // Only a real, WEKA-backed dataset with an active session can be asked about.
      if (!datasetId || !studySessionId || !wekaType) return [];
      const res = await requestTypeQuestions({
        datasetId,
        studySessionId,
        column: columnName,
        wekaType,
        stage: "domain",
      });
      return res.questions;
    },
    enabled: enabled && !!datasetId && !!studySessionId && !!wekaType && !!columnName,
    staleTime: Infinity,
    // A failed generation must never break the Type tab — fall back to no pills.
    retry: false,
  });
}
