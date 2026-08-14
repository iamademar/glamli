/**
 * Keep the chat panel in sync with the persisted transcript across stage
 * navigation — not just on boot. The panel renders from the in-memory assistant
 * store, which `SessionGate` hydrates once at boot; without this hook a persisted
 * message (e.g. a stage-entry welcome seeded backend-side) would not appear when
 * you navigate to its stage client-side.
 *
 * On each stage change it refetches `GET /api/chat-messages` (cached with a short
 * staleTime so rapid back-and-forth is served from cache) and `mergeMessages` the
 * result into the feed — a union by id that never wipes client-only or streaming
 * bubbles and never duplicates a message already shown. Mounted once in AppShell.
 */
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";

import { fetchChatHistory } from "@/api/chat";
import { queryKeys } from "@/api/queryKeys";
import { stageFromPath } from "@/app/stages";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";

export function useStageTranscript(): void {
  const location = useLocation();
  const stage = stageFromPath(location.pathname);
  const studySessionId = useSessionStore((s) => s.studySessionId);
  const datasetId = useSessionStore((s) => s.datasetId);

  const { data } = useQuery({
    queryKey: queryKeys.chatHistory(studySessionId ?? ""),
    queryFn: () => fetchChatHistory(studySessionId as string),
    enabled: studySessionId != null,
    // The query auto-refetches when this window lapses (on the next render that
    // reads it — e.g. a stage change), so rapid stage hops are served from cache
    // while a genuine re-entry after the window picks up turns persisted while away.
    staleTime: 10_000,
  });

  // Merge whatever the query holds into the feed on each stage entry (and whenever
  // the data refreshes). Additive + deduped by id, so re-merging the same transcript
  // when only the stage changed is a cheap no-op — but a row tagged to the
  // newly-entered stage now surfaces in the panel.
  useEffect(() => {
    if (!data || data.length === 0) return;
    useAssistantStore.getState().mergeMessages(data, { markSeenDatasetId: datasetId ?? null });
    // `stage` is intentionally a dependency: re-merge on stage change even if `data`
    // is unchanged, so the stage-scoped panel reflects the entered stage's turns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, datasetId, stage]);
}
