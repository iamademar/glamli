/**
 * Run-stage backend wiring (plan 09, master §8 Stage 4, §14). Replaces the mock
 * `useAutomlRun` timer with a real SSE-driven model run.
 *
 * On mount it resolves what to run, in order of preference:
 *  - if a `runId` is already in the store (page refresh mid-run), re-read it and
 *    re-subscribe — the run survives the refresh, it does not restart;
 *  - else if a confirmed `experimentPlanId` is in the store, start it;
 *  - else fetch the latest plan for the dataset from the backend (the source of
 *    truth). If it's confirmed, start it and backfill the store; if it exists but is
 *    unconfirmed, or there is none, expose a `notReady` state so the Run stage shows a
 *    clear "go back to Setup" message instead of hanging on a spinner forever.
 *
 * The subscription streams named states (no fake percentages); the store's `runStatus`
 * mirrors the latest so the workflow rail / a refresh can resume. `training.started`,
 * `model.selected`, `training.completed`, and `training.failed` telemetry fire at the
 * lifecycle boundaries. `cancel()` requests server-side cancellation.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { getLatestExperimentPlan } from "@/api/experimentPlans";
import { queryKeys } from "@/api/queryKeys";
import {
  cancelModelRun,
  getModelRun,
  isTerminal,
  retryModelRun,
  startModelRun,
  subscribeModelRunEvents,
} from "@/api/modelRuns";
import type { ModelRun } from "@/api/types";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

export interface UseModelRun {
  run: ModelRun | null;
  status: ModelRun["status"] | null;
  done: boolean;
  failed: boolean;
  error: string | null;
  /** True when there is no runnable (confirmed) plan — the stage shows a Setup prompt. */
  notReady: boolean;
  notReadyReason: string | null;
  cancel: () => void;
  /** Queue a fresh run for the same plan after a failure, then follow it. */
  retry: () => void;
}

export function useModelRun(): UseModelRun {
  const { track } = useTelemetry();
  const queryClient = useQueryClient();
  const studySessionId = useSessionStore((s) => s.studySessionId);

  const experimentPlanId = useWorkflowStore((s) => s.experimentPlanId);
  const storedRunId = useWorkflowStore((s) => s.runId);
  const setRunId = useWorkflowStore((s) => s.setRunId);
  const setRunStatus = useWorkflowStore((s) => s.setRunStatus);
  const setRunDone = useWorkflowStore((s) => s.setRunDone);
  const setExperimentPlanId = useWorkflowStore((s) => s.setExperimentPlanId);
  // The dataset under study — the parsed file's server id (same source SetupStage uses).
  const datasetId = useWorkflowStore(
    (s) => s.files.find((f) => f.datasetId && f.status === "parsed")?.datasetId ?? null,
  );

  const [run, setRun] = useState<ModelRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notReadyReason, setNotReadyReason] = useState<string | null>(null);
  // The id of the run we've begun starting/resuming, so the effect starts exactly one
  // run even as it re-runs when its inputs hydrate (studySessionId arrives async). A
  // StrictMode double-mount that races two POSTs is deduped server-side via the
  // idempotency key below — the backend returns the same run for both.
  const startingRef = useRef(false);

  const onTerminal = useCallback(
    (final: ModelRun | null) => {
      if (!final) return;
      setRunStatus(final.status);
      if (final.status === "completed") {
        setRunDone(true);
        if (final.report) {
          track("model.selected", { modelId: final.report.selectedModelId });
        }
        track("training.completed", { runId: final.id });
        // The Predict gate unlocks server-side now; nudge the workflow query.
        if (studySessionId) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.workflow(studySessionId),
          });
        }
      } else if (final.status === "failed") {
        setError(final.errorMessage ?? "The run failed.");
        track("training.failed", { runId: final.id, errorCode: final.errorCode });
      }
    },
    [track, setRunDone, setRunStatus, studySessionId, queryClient],
  );

  // Start (or resume) the run as soon as the inputs it needs are available. The session
  // store is NOT persisted — studySessionId hydrates async via POST /study-sessions/start
  // — so this effect DEPENDS on studySessionId (and the resolve inputs) and re-runs when
  // they arrive, rather than firing once on mount and getting stuck. ``cancelled`` is a
  // per-run local (reset every mount, so StrictMode's unmount→remount doesn't leave a
  // stale "cancelled" flag), and ``startingRef`` prevents a second POST within a mount;
  // a StrictMode double-mount that still races two POSTs is deduped server-side by the
  // idempotency key.
  useEffect(() => {
    if (!studySessionId) return; // wait for the async session hydration
    if (startingRef.current) return; // a start/resume is already in flight or done
    startingRef.current = true;

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    const subscribe = (runId: string) => {
      unsubscribe = subscribeModelRunEvents(runId, {
        onState: (r) => {
          if (cancelled) return;
          setRun(r);
          setRunStatus(r.status);
        },
        onDone: (final) => {
          if (!cancelled) onTerminal(final);
        },
        onError: (msg) => {
          if (!cancelled) setError(msg);
        },
      });
    };

    /** Resolve the confirmed plan id to run, or set a notReady reason and return null. */
    const resolvePlanId = async (): Promise<string | null> => {
      if (experimentPlanId) return experimentPlanId;
      if (!datasetId) {
        setNotReadyReason("Upload a dataset and confirm an experiment plan in Setup first.");
        return null;
      }
      const plan = await getLatestExperimentPlan(datasetId);
      if (!plan) {
        setNotReadyReason("No experiment plan yet — go back to Setup to create one.");
        return null;
      }
      if (!plan.confirmed) {
        setNotReadyReason("Confirm your experiment plan in Setup before running it.");
        return null;
      }
      setExperimentPlanId(plan.id); // backfill the store so a refresh is cheap
      return plan.id;
    };

    const begin = async () => {
      try {
        let current: ModelRun;
        if (storedRunId) {
          // Resume: read current state first (refresh survival), then stream.
          current = await getModelRun(storedRunId);
        } else {
          const planId = await resolvePlanId();
          if (planId === null) {
            // notReady — nothing to run yet; allow a later start once inputs change.
            startingRef.current = false;
            return;
          }
          if (cancelled) return;
          // Idempotency key = session+plan, so a StrictMode double-mount (or a quick
          // refresh) returns the SAME run instead of creating duplicates.
          current = await startModelRun({
            experimentPlanId: planId,
            studySessionId,
            idempotencyKey: `run_${studySessionId}_${planId}`,
          });
          setRunId(current.id);
          // Only when this POST actually queued work. The create is idempotent on
          // (session, plan), so it can hand back a run that already finished —
          // emitting training.started for that would be false study telemetry.
          if (!isTerminal(current.status)) {
            track("training.started", { runId: current.id });
          }
          // Creating the run is what seeds the Stage 4 welcome into the thread
          // (backend-side, like Upload/Domain). useStageTranscript already fetched the
          // history on stage entry — BEFORE this POST — so that fetch missed the new
          // row. Invalidate the chat-history query so it refetches and the welcome
          // surfaces on this visit rather than only after the 10s staleTime lapses.
          void queryClient.invalidateQueries({
            queryKey: queryKeys.chatHistory(studySessionId),
          });
        }
        if (cancelled) return;
        setRun(current);
        setRunStatus(current.status);
        if (isTerminal(current.status)) {
          onTerminal(current);
          return; // no stream needed for an already-finished run
        }
        subscribe(current.id);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not start the run.");
        }
      }
    };

    void begin();
    return () => {
      cancelled = true;
      unsubscribe?.();
      // Allow a remount (StrictMode, or a dep-driven re-run after cleanup) to start
      // again; the idempotency key makes a repeat POST return the same run.
      startingRef.current = false;
    };
  }, [
    studySessionId,
    storedRunId,
    experimentPlanId,
    datasetId,
    onTerminal,
    setRunId,
    setRunStatus,
    setExperimentPlanId,
    track,
  ]);

  const cancel = useCallback(() => {
    if (!run || isTerminal(run.status)) return;
    void cancelModelRun(run.id)
      .then((r) => {
        setRun(r);
        setRunStatus(r.status);
      })
      .catch(() => {
        /* leave the UI as-is; the worker still observes the request if it lands */
      });
  }, [run, setRunStatus]);

  const retry = useCallback(() => {
    if (!run || run.status !== "failed") return;
    void retryModelRun(run.id)
      .then((fresh) => {
        setError(null);
        setRun(fresh);
        setRunStatus(fresh.status);
        track("training.started", { runId: fresh.id, retryOf: run.id });
        // Point the store at the new run. `storedRunId` is an effect dep: its change
        // triggers the effect's cleanup (resets `startingRef`, unsubscribes the old
        // stream) then re-runs, resuming + subscribing the fresh run.
        setRunId(fresh.id);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Could not retry the run.");
      });
  }, [run, setRunId, setRunStatus, track]);

  return {
    run,
    status: run?.status ?? null,
    done: run?.status === "completed",
    failed: run?.status === "failed",
    error,
    notReady: notReadyReason !== null,
    notReadyReason,
    cancel,
    retry,
  };
}
