/**
 * Explore follow-up questions hook. For a REAL uploaded dataset (the file in the
 * workflow store carries a `datasetId`) it fetches LLM-generated, dataset-grounded
 * follow-up questions once and caches them (the questions are stable for a dataset).
 * For mock/fixture files — or when there is no active session — it returns empty
 * groups, so the modals simply render no pills rather than stale hardcoded copy.
 *
 * The questions feed the click-to-ask pills; sending one routes to the real chat
 * agent (`POST /api/chat`), which produces the answer live.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { requestExploreQuestions, type ExploreQuestions } from "@/api/exploreQuestions";
import { useDatasetFamiliarity } from "@/features/upload/useDatasetFamiliarity";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

const EMPTY: ExploreQuestions = { columns: {}, tiles: {} };

export function useExploreQuestions(
  fileName: string,
): UseQueryResult<ExploreQuestions, Error> {
  const datasetId = useWorkflowStore((s) =>
    s.files.find((f) => f.name === fileName)?.datasetId,
  );
  const studySessionId = useSessionStore((s) => s.studySessionId);
  // The familiarity modal answer feeds the generation prompt's tone (backend
  // side); don't generate until it's confirmed answered, so a user reaching
  // Explore without going through Upload (back button, deep link, refresh)
  // never gets questions generated against an unanswered familiarity row.
  const familiarity = useDatasetFamiliarity(datasetId);
  const familiarityAnswered = familiarity.checked && familiarity.existing !== null;

  return useQuery<ExploreQuestions, Error>({
    queryKey: ["explore-questions", datasetId ?? "mock"],
    queryFn: async (): Promise<ExploreQuestions> => {
      // Only a real, WEKA-backed dataset with an active session can be oriented.
      if (!datasetId || !studySessionId) return EMPTY;
      return requestExploreQuestions({ datasetId, studySessionId, stage: "explore" });
    },
    enabled: fileName.length > 0 && (!datasetId || familiarityAnswered),
    staleTime: Infinity,
    // A failed generation must never break the Explore view — fall back to no pills.
    retry: false,
  });
}
