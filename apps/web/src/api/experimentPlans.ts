/**
 * Experiment plan API (plan 08, master §5.4, §8 Stage 3).
 *
 * Two surfaces:
 *  - `requestExperimentPlan` asks the Experiment Planner agent to PROPOSE a plan for a
 *    dataset (grounded in its confirmed domain spec) and persist a new version. The
 *    backend validates the plan against the real schema + approved model registry and
 *    rejects (422) anything the executor could not honour.
 *  - `confirmExperimentPlan` marks a persisted plan confirmed — the one signal the
 *    Run-stage workflow gate reads. Non-binding until then.
 *
 * Hand-written like `domainSpecifications.ts` (the repo does not generate api.d.ts).
 */
import { ApiError, client } from "./client";
import type { ExperimentPlan } from "./types";

/**
 * The latest persisted plan for a dataset, or null if none exists yet.
 *
 * Two views: the default (Run's) prefers the latest *confirmed* plan — Run resolves which
 * plan to execute from the backend rather than a transient client store value. Setup passes
 * `preferLatest: true` to get the true newest version (confirmed or not), so a just-saved
 * unconfirmed edit doesn't revert to an older confirmed version on refresh. `confirmed` on
 * the result tells the caller whether it is runnable.
 */
export async function getLatestExperimentPlan(
  datasetId: string,
  opts?: { preferLatest?: boolean },
): Promise<ExperimentPlan | null> {
  const q = new URLSearchParams({ datasetId });
  if (opts?.preferLatest) q.set("preferLatest", "true");
  try {
    return await client.get<ExperimentPlan>(`/experiment-plans/latest?${q.toString()}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Ask the Experiment Planner agent to propose + persist a plan for a dataset. */
export async function requestExperimentPlan(input: {
  datasetId: string;
  studySessionId: string;
  taskAttemptId?: string;
  businessQuestion?: string;
  stage?: string;
}): Promise<ExperimentPlan> {
  return client.post<ExperimentPlan>("/experiment-plans", input);
}

/** Confirm a persisted plan, flipping the Run-stage gate. */
export async function confirmExperimentPlan(id: string): Promise<ExperimentPlan> {
  return client.post<ExperimentPlan>(
    `/experiment-plans/${encodeURIComponent(id)}/confirm`,
  );
}

/** One selectable preprocessing step for the Setup edit modal. `available` reflects
 *  whether WEKA currently reports the step's underlying filter class present. */
export interface PreprocessingOption {
  id: string;
  label: string;
  description: string;
  available: boolean;
}

/**
 * The runnable preprocessing steps a user may choose from, sourced live from WEKA
 * (intersected with the steps the executor can actually apply). A WEKA read failure
 * degrades gracefully server-side (all steps returned, marked available).
 */
export async function getPreprocessingOptions(): Promise<PreprocessingOption[]> {
  return client.get<PreprocessingOption[]>("/experiment-plans/preprocessing-options");
}

/**
 * Save the user's edited preprocessing steps. This persists a NEW (unconfirmed) plan
 * version and returns it — the caller must re-confirm before Run unlocks. An off-list
 * step id is rejected (422).
 */
export async function updatePreprocessingSteps(
  id: string,
  steps: string[],
): Promise<ExperimentPlan> {
  return client.put<ExperimentPlan>(
    `/experiment-plans/${encodeURIComponent(id)}/preprocessing`,
    { preprocessingSteps: steps },
  );
}

/** One selectable candidate model for the Setup model editor. `available` is false only
 *  for the few dataset-conditional models this plan's dataset cannot run (e.g. a
 *  two-category-only model on a 3-class target), with `unavailableReason` carrying the
 *  participant-facing explanation shown on the greyed-out option. `isBaseline` flags the
 *  model the plan must always include, so the modal locks its checkbox. `family` is the
 *  structural WEKA-package family (tree/linear/bayes/rules/ensemble/lazy), used by the
 *  custom model browser's filter chips. */
export interface ModelOption {
  id: string;
  label: string;
  description: string;
  available: boolean;
  unavailableReason?: string | null;
  isBaseline: boolean;
  family: string;
}

/**
 * The candidate models a user may choose from, for a given task type. The approved set
 * differs by task type (classification vs regression), so the plan's `taskType` is passed.
 * Passing the plan's id lets the server grey out dataset-conditional models this
 * dataset cannot run; omitting it returns every option as available.
 */
export async function getModelOptions(taskType: string, planId?: string): Promise<ModelOption[]> {
  const q = new URLSearchParams({ taskType });
  if (planId) q.set("planId", planId);
  return client.get<ModelOption[]>(`/experiment-plans/model-options?${q.toString()}`);
}

/**
 * Save the user's edited candidate models. Persists a NEW (unconfirmed) plan version and
 * returns it — the caller must re-confirm before Run unlocks. `baseline` is always kept
 * server-side; a model id not approved for the task type is rejected (422).
 */
export async function updateModelIds(
  id: string,
  candidateModelIds: string[],
): Promise<ExperimentPlan> {
  return client.put<ExperimentPlan>(
    `/experiment-plans/${encodeURIComponent(id)}/models`,
    { candidateModelIds },
  );
}

/** One selectable metric for the Setup metric editor. The approved set is a closed,
 *  WEKA-anchored table per task type, so every option is always computable (no
 *  `available` flag). `isPrimaryRecommended` flags the metric the planner originally
 *  chose as primary, so the modal can pin its "Recommended" pill. */
export interface MetricOption {
  id: string;
  label: string;
  description: string;
  isPrimaryRecommended: boolean;
}

/**
 * The metrics a user may choose from, for a given task type. The approved set differs by
 * task type (classification vs regression), so the plan's `taskType` is passed. Passing
 * the plan's id lets the server flag which metric was originally recommended as primary;
 * omitting it flags none.
 */
export async function getMetricOptions(
  taskType: string,
  planId?: string,
): Promise<MetricOption[]> {
  const q = new URLSearchParams({ taskType });
  if (planId) q.set("planId", planId);
  return client.get<MetricOption[]>(`/experiment-plans/metric-options?${q.toString()}`);
}

/** The user's edited primary + secondary metrics (Setup step-4 metric editor). */
export interface MetricUpdate {
  primaryMetric: string;
  secondaryMetrics: string[];
}

/**
 * Save the user's edited primary + secondary metrics. Persists a NEW (unconfirmed) plan
 * version and returns it — the caller must re-confirm before Run unlocks. The primary
 * metric determines the winning model. An off-task primary is rejected (422); off-task /
 * duplicate secondaries are dropped server-side.
 */
export async function updateMetrics(
  id: string,
  update: MetricUpdate,
): Promise<ExperimentPlan> {
  return client.put<ExperimentPlan>(
    `/experiment-plans/${encodeURIComponent(id)}/metrics`,
    update,
  );
}

/** The user's edited evaluation method + parameters (Setup step-5 editor). */
export interface EvaluationUpdate {
  evaluationMethod: "cross_validation" | "percentage_split";
  cvFolds: number;
  splitSeed: number;
  splitTrainPercent: number;
  splitPreserveOrder: boolean;
}

/**
 * Save the user's edited evaluation method + parameters. Persists a NEW (unconfirmed)
 * plan version and returns it — the caller must re-confirm before Run unlocks. An
 * unsupported method, or an invalid fold count / train percent, is rejected (422).
 */
export async function updateEvaluation(
  id: string,
  update: EvaluationUpdate,
): Promise<ExperimentPlan> {
  return client.put<ExperimentPlan>(
    `/experiment-plans/${encodeURIComponent(id)}/evaluation`,
    update,
  );
}
