/**
 * The per-candidate Model Card query, shared by the Run results hero and the leaderboard
 * rows. Deliberately ONE definition: hero and the winner's row resolve to the same
 * `queryKeys.modelCard` entry, so opening the winner's row costs no second fetch.
 */
import { useQuery } from "@tanstack/react-query";

import { getCandidateModelCard } from "@/api/modelCards";
import { queryKeys } from "@/api/queryKeys";
import type { CandidateResult } from "@/api/types";

/** Per-candidate model card query — cached, shared between hero and row expansion. */
export function useCandidateCard(runId: string, candidate: CandidateResult | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.modelCard(runId, candidate?.id ?? "none"),
    queryFn: () => getCandidateModelCard(runId, candidate!.id),
    enabled: enabled && !!candidate && !candidate.failed,
    staleTime: Infinity, // the card never changes once the run has completed
    retry: 1,
  });
}
