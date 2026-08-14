/**
 * Setup backend wiring (plan 08, master §8 Stage 3). Real-only: this hook bridges the
 * Setup UI and the two experiment-plan endpoints.
 *
 *  - `plan` holds the Experiment Planner agent's proposed + persisted plan, fetched
 *    once per dataset on mount. `experiment.plan_created` telemetry fires when it lands.
 *  - `confirm()` marks the plan confirmed (POST /experiment-plans/{id}/confirm), which
 *    flips the server-side Run-stage gate. It updates local state, invalidates the
 *    workflow query so the rail re-reads, and fires `experiment.plan_confirmed`. It
 *    resolves to a boolean — true on success (or already-confirmed), false on failure —
 *    and sets `confirmError` on failure, so a merged Confirm+Continue button can avoid
 *    navigating away when the confirm POST didn't land.
 *
 * A propose failure (e.g. the agent produced an invalid plan) is surfaced as `error`
 * with a `retry()`, not swallowed — otherwise the user is left with an empty panel and
 * can walk to a dead Run page. `retry()` re-requests the plan.
 */
import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  confirmExperimentPlan,
  getLatestExperimentPlan,
  requestExperimentPlan,
  updateEvaluation as updateEvaluationRequest,
  type EvaluationUpdate,
  updateMetrics as updateMetricsRequest,
  type MetricUpdate,
  updateModelIds,
  updatePreprocessingSteps,
} from "@/api/experimentPlans";
import { queryKeys } from "@/api/queryKeys";
import type { ExperimentPlan } from "@/api/types";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

export function useSetupPlan(datasetId: string | undefined) {
  const { track } = useTelemetry();
  const queryClient = useQueryClient();
  const studySessionId = useSessionStore((s) => s.studySessionId);
  const setExperimentPlanId = useWorkflowStore((s) => s.setExperimentPlanId);
  const setRunId = useWorkflowStore((s) => s.setRunId);
  const setRunStatus = useWorkflowStore((s) => s.setRunStatus);
  const [plan, setPlan] = useState<ExperimentPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Confirm-POST failure, kept separate from `error` (a propose failure) — they have
  // different recovery UX (retry the confirm inline vs. re-propose the whole plan).
  const [confirmError, setConfirmError] = useState<string | null>(null);
  // Bumped by retry() to re-run the propose effect.
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  // Load the plan once per dataset (and on retry). Adopt ANY existing plan for this
  // dataset — confirmed OR unconfirmed — so a just-saved preprocessing edit survives a
  // refresh instead of being discarded and replaced by a fresh LLM proposal. We fetch
  // the newest version (`preferLatest`) so the edit, not an older confirmed version,
  // is shown. A fresh plan is proposed only when the dataset has NO plan yet.
  // `retry()` (attempt > 0) skips the adopt block to force a re-propose on purpose;
  // the server-side churn guard then reuses the unconfirmed draft rather than stacking
  // a new version.
  useEffect(() => {
    if (!datasetId || !studySessionId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    const load = async () => {
      if (attempt === 0) {
        const existing = await getLatestExperimentPlan(datasetId, {
          preferLatest: true,
        }).catch(() => null);
        if (cancelled) return;
        if (existing) {
          setPlan(existing);
          setExperimentPlanId(existing.id);
          return;
        }
      }
      const p = await requestExperimentPlan({ datasetId, studySessionId, stage: "setup" });
      if (cancelled) return;
      setPlan(p);
      track("experiment.plan_created", {
        datasetId,
        candidateModelIds: p.candidateModelIds,
      });
    };

    void load()
      .catch((err) => {
        if (cancelled) return;
        // Surface the failure so Setup can show a retry, not an empty panel that
        // silently strands the user at Run.
        setError(
          err instanceof Error ? err.message : "Couldn't generate an experiment plan.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId, studySessionId, attempt]);

  const confirm = useCallback(async (): Promise<boolean> => {
    if (!plan) return false;
    if (plan.confirmed) return true; // idempotent: already confirmed is a success
    setConfirming(true);
    setConfirmError(null);
    try {
      const confirmed = await confirmExperimentPlan(plan.id);
      setPlan(confirmed);
      track("experiment.plan_confirmed", { planId: confirmed.id });
      // Hand the confirmed plan to the Run stage and clear any prior run so a fresh
      // confirmation starts a new experiment (plan 09).
      setExperimentPlanId(confirmed.id);
      setRunId(null);
      setRunStatus(null);
      // The Run gate now reads confirmed=true server-side; nudge any workflow query.
      if (studySessionId) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.workflow(studySessionId),
        });
      }
      return true;
    } catch (err) {
      // Confirm failed (network / 404) — report it so a merged Continue button does
      // NOT navigate to a Run stage whose gate never flipped; leave the button enabled.
      console.warn("experiment-plan confirm failed", err);
      setConfirmError("Couldn't confirm the plan. Check your connection and try again.");
      return false;
    } finally {
      setConfirming(false);
    }
  }, [
    plan,
    studySessionId,
    queryClient,
    track,
    setExperimentPlanId,
    setRunId,
    setRunStatus,
  ]);

  // Save edited preprocessing steps. Persists a NEW, unconfirmed plan version, so the
  // returned plan flips `confirmed` back to false and the sidebar re-shows Confirm.
  // Mirrors `confirm`: the server is the source of truth, then we set local state from
  // its response. Resolves true on success, false on failure (the modal shows an error).
  const updatePreprocessing = useCallback(
    async (steps: string[]): Promise<boolean> => {
      if (!plan) return false;
      try {
        const updated = await updatePreprocessingSteps(plan.id, steps);
        setPlan(updated);
        setExperimentPlanId(updated.id);
        // The experiment changed — clear any prior run so Run starts fresh, and nudge
        // the workflow query since the (now-unconfirmed) plan re-blocks the Run gate.
        setRunId(null);
        setRunStatus(null);
        if (studySessionId) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.workflow(studySessionId),
          });
        }
        track("experiment.preprocessing_edited", { planId: updated.id, steps });
        return true;
      } catch (err) {
        console.warn("experiment-plan preprocessing update failed", err);
        return false;
      }
    },
    [
      plan,
      studySessionId,
      queryClient,
      track,
      setExperimentPlanId,
      setRunId,
      setRunStatus,
    ],
  );

  // Save edited candidate models. Mirrors updatePreprocessing exactly: persists a NEW,
  // unconfirmed plan version (flipping `confirmed` back to false so the sidebar re-shows
  // Confirm), sets local state from the server response, clears any prior run, and nudges
  // the workflow query. Resolves true on success, false on failure (the modal shows an error).
  const updateModels = useCallback(
    async (ids: string[]): Promise<boolean> => {
      if (!plan) return false;
      try {
        const updated = await updateModelIds(plan.id, ids);
        setPlan(updated);
        setExperimentPlanId(updated.id);
        setRunId(null);
        setRunStatus(null);
        if (studySessionId) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.workflow(studySessionId),
          });
        }
        track("experiment.models_edited", {
          planId: updated.id,
          models: ids,
          preset: updated.activePreset,
        });
        return true;
      } catch (err) {
        console.warn("experiment-plan models update failed", err);
        return false;
      }
    },
    [
      plan,
      studySessionId,
      queryClient,
      track,
      setExperimentPlanId,
      setRunId,
      setRunStatus,
    ],
  );

  // Save edited evaluation method + parameters. Mirrors updateModels/updatePreprocessing
  // exactly: persists a NEW, unconfirmed plan version, sets local state from the server
  // response, clears any prior run, and nudges the workflow query. Resolves true on
  // success, false on failure (the modal shows an error).
  const updateEvaluation = useCallback(
    async (update: EvaluationUpdate): Promise<boolean> => {
      if (!plan) return false;
      try {
        const updated = await updateEvaluationRequest(plan.id, update);
        setPlan(updated);
        setExperimentPlanId(updated.id);
        setRunId(null);
        setRunStatus(null);
        if (studySessionId) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.workflow(studySessionId),
          });
        }
        track("experiment.evaluation_edited", {
          planId: updated.id,
          evaluationMethod: update.evaluationMethod,
          cvFolds: update.cvFolds,
          splitSeed: update.splitSeed,
          splitTrainPercent: update.splitTrainPercent,
          splitPreserveOrder: update.splitPreserveOrder,
        });
        return true;
      } catch (err) {
        console.warn("experiment-plan evaluation update failed", err);
        return false;
      }
    },
    [
      plan,
      studySessionId,
      queryClient,
      track,
      setExperimentPlanId,
      setRunId,
      setRunStatus,
    ],
  );

  // Save edited primary + secondary metrics. Mirrors updateEvaluation/updateModels
  // exactly: persists a NEW, unconfirmed plan version, sets local state from the server
  // response, clears any prior run, and nudges the workflow query. Resolves true on
  // success, false on failure (the modal shows an error).
  const updateMetrics = useCallback(
    async (update: MetricUpdate): Promise<boolean> => {
      if (!plan) return false;
      try {
        const updated = await updateMetricsRequest(plan.id, update);
        setPlan(updated);
        setExperimentPlanId(updated.id);
        setRunId(null);
        setRunStatus(null);
        if (studySessionId) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.workflow(studySessionId),
          });
        }
        track("experiment.metrics_edited", {
          planId: updated.id,
          primaryMetric: update.primaryMetric,
          secondaryMetrics: update.secondaryMetrics,
        });
        return true;
      } catch (err) {
        console.warn("experiment-plan metrics update failed", err);
        return false;
      }
    },
    [
      plan,
      studySessionId,
      queryClient,
      track,
      setExperimentPlanId,
      setRunId,
      setRunStatus,
    ],
  );

  return {
    plan,
    confirmed: Boolean(plan?.confirmed),
    loading,
    confirming,
    error,
    confirmError,
    retry,
    confirm,
    updatePreprocessing,
    updateModels,
    updateEvaluation,
    updateMetrics,
  };
}
