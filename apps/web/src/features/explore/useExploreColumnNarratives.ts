/**
 * Explore column narratives hook. For a REAL uploaded dataset (the file in the
 * workflow store carries a `datasetId`) it fetches LLM-generated, tone-adjusted
 * column descriptions once and caches them (stable for a dataset + user's
 * expertise). For mock/fixture files — or when there is no active session — it
 * returns no descriptions, so the column modal simply omits the description
 * rather than showing stale hardcoded copy.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import {
  requestExploreColumnNarratives,
  type ExploreColumnNarratives,
} from "@/api/exploreColumnNarratives";
import { useDatasetFamiliarity } from "@/features/upload/useDatasetFamiliarity";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

const EMPTY: ExploreColumnNarratives = { descriptions: {} };

export function useExploreColumnNarratives(
  fileName: string,
): UseQueryResult<ExploreColumnNarratives, Error> {
  const datasetId = useWorkflowStore((s) =>
    s.files.find((f) => f.name === fileName)?.datasetId,
  );
  const studySessionId = useSessionStore((s) => s.studySessionId);
  // The familiarity modal answer feeds the generation prompt's tone (backend
  // side); don't generate until it's confirmed answered, so a user reaching
  // Explore without going through Upload (back button, deep link, refresh)
  // never gets narratives generated against an unanswered familiarity row.
  const familiarity = useDatasetFamiliarity(datasetId);
  const familiarityAnswered = familiarity.checked && familiarity.existing !== null;

  return useQuery<ExploreColumnNarratives, Error>({
    queryKey: ["explore-column-narratives", datasetId ?? "mock"],
    queryFn: async (): Promise<ExploreColumnNarratives> => {
      // Only a real, WEKA-backed dataset with an active session can be described.
      if (!datasetId || !studySessionId) return EMPTY;
      return requestExploreColumnNarratives({ datasetId, studySessionId, stage: "explore" });
    },
    enabled: fileName.length > 0 && (!datasetId || familiarityAnswered),
    staleTime: Infinity,
    // A failed generation must never break the Explore view — fall back to no description.
    retry: false,
  });
}
