/**
 * Dataset familiarity backend wiring — the Domain wizard's 4th step. Separate
 * from `useDomainSpec` (which already coordinates debounced persistence, agent
 * proposal fetching, and welcome-seeding/thinking-dots — unrelated concerns).
 * This hook only debounces a PUT of the user-confirmed familiarity state, the
 * same `persist`/`flush` shape as `useDomainSpec` but without the extras: no
 * proposal, no LLM call, no chat seeding.
 *
 * Note the PUT is a whole-row upsert, not a patch: a payload that omits
 * `familiarityNote` clears any stored note. Callers must always send the full
 * current state, never just the field they changed.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  getDatasetFamiliarity,
  putDatasetFamiliarity,
  type DatasetFamiliarityPayload,
  type OverallFamiliarity,
} from "@/api/datasetFamiliarity";
import { useSessionStore } from "@/store/sessionStore";

const PERSIST_DEBOUNCE_MS = 400;

export function useDatasetFamiliarity(datasetId: string | undefined) {
  const studySessionId = useSessionStore((s) => s.studySessionId);

  // Whether this dataset already has a recorded familiarity — checked on
  // mount so a remount doesn't re-prompt for a dataset already answered in a
  // prior visit (the backend, not local component state, is the source of
  // truth for "already answered").
  const [existing, setExisting] = useState<OverallFamiliarity | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!datasetId) {
      setChecked(false);
      return;
    }
    let cancelled = false;
    setChecked(false);
    void getDatasetFamiliarity(datasetId)
      .then((row) => {
        if (cancelled) return;
        setExisting(row?.overallFamiliarity ?? null);
      })
      .catch(() => {
        // Fail open: a fetch error must never silently block the required
        // modal from ever showing again.
        if (!cancelled) setExisting(null);
      })
      .finally(() => {
        if (!cancelled) setChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [datasetId]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persist = useCallback(
    (payload: Omit<DatasetFamiliarityPayload, "studySessionId">) => {
      if (!datasetId || !studySessionId) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void putDatasetFamiliarity(datasetId, { studySessionId, ...payload }).catch(
          (err) => {
            console.warn("dataset-familiarity save failed", err);
          },
        );
      }, PERSIST_DEBOUNCE_MS);
    },
    [datasetId, studySessionId],
  );

  const flush = useCallback(
    async (payload: Omit<DatasetFamiliarityPayload, "studySessionId">): Promise<void> => {
      if (!datasetId || !studySessionId) return;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      await putDatasetFamiliarity(datasetId, { studySessionId, ...payload });
    },
    [datasetId, studySessionId],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { persist, flush, existing, checked };
}
