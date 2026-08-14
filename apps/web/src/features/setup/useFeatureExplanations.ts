/**
 * Setup feature-explanations wiring (plan 08 follow-up, master §8 Stage 3). Batch: one
 * LLM call generates all per-column ML-treatment explanations when the Setup stage mounts,
 * cached by react-query keyed by datasetId (staleTime Infinity — a frozen, temp-0 set per
 * dataset). The feature modal reads the explanation for the clicked column, falling back to
 * its static copy when the assistant is unavailable (errors surface via react-query and are
 * swallowed at the consumer).
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import {
  requestFeatureExplanations,
  type FeatureExplanations,
} from "@/api/featureExplanations";
import { queryKeys } from "@/api/queryKeys";
import { useSessionStore } from "@/store/sessionStore";

export function useFeatureExplanations(
  datasetId: string | undefined,
): UseQueryResult<FeatureExplanations, Error> {
  const studySessionId = useSessionStore((s) => s.studySessionId);
  return useQuery<FeatureExplanations, Error>({
    queryKey: queryKeys.featureExplanations(datasetId ?? "none"),
    queryFn: () =>
      requestFeatureExplanations({
        datasetId: datasetId!,
        studySessionId: studySessionId!,
        stage: "setup",
      }),
    enabled: Boolean(datasetId && studySessionId),
    staleTime: Infinity,
  });
}
