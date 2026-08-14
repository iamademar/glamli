/**
 * Model-run API + SSE client (plan 09, master §8 Stage 4, §13).
 *
 * The Run stage POSTs a run for the confirmed experiment plan, then subscribes to the
 * server's named-state stream over SSE. No fake percentages — the UI shows named
 * stages driven by the real `status`.
 *
 *  - `startModelRun` / `getModelRun` / `cancelModelRun` — the REST surface.
 *  - `subscribeModelRunEvents` — an EventSource wrapper (the app's first SSE consumer)
 *    that decodes each `state` frame into a `ModelRun` and closes on a terminal state.
 *  - `RUN_STEPS` / `runStepState` — the pure display reducer (unit-tested): maps the
 *    current status to a done/active/idle state per named step.
 */
import { client } from "./client";
import type { ModelRun, RunStatus } from "./types";

export async function startModelRun(input: {
  experimentPlanId: string;
  studySessionId: string;
  datasetId?: string;
  idempotencyKey?: string;
}): Promise<ModelRun> {
  return client.post<ModelRun>("/model-runs", input);
}

export async function getModelRun(id: string): Promise<ModelRun> {
  return client.get<ModelRun>(`/model-runs/${encodeURIComponent(id)}`);
}

export async function cancelModelRun(id: string): Promise<ModelRun> {
  return client.post<ModelRun>(`/model-runs/${encodeURIComponent(id)}/cancel`);
}

/** Queue a fresh run for a failed run's plan (idempotent per failed run). */
export async function retryModelRun(id: string): Promise<ModelRun> {
  return client.post<ModelRun>(`/model-runs/${encodeURIComponent(id)}/retry`);
}

/** Terminal states — the stream closes and the run no longer changes. */
export const TERMINAL_STATUSES: readonly RunStatus[] = [
  "completed",
  "failed",
  "cancelled",
];

export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/**
 * The ordered, named steps shown in the Run timeline. These are the non-terminal
 * working states, each with a participant-facing label (the backend's raw `status`
 * strings stay internal). `generating_explanation` is included for forward
 * compatibility (plan 10) but is a no-op state today.
 */
export const RUN_STEPS: ReadonlyArray<{ status: RunStatus; label: string }> = [
  { status: "validating", label: "Checking the experiment plan" },
  { status: "preparing_data", label: "Preparing the data" },
  { status: "training_baseline", label: "Training the baseline model" },
  { status: "training_candidates", label: "Training the candidate models" },
  { status: "evaluating", label: "Evaluating the models" },
  { status: "running_diagnostics", label: "Running diagnostics" },
  { status: "selecting_model", label: "Selecting the best model" },
];

const _STEP_ORDER: RunStatus[] = ["queued", ...RUN_STEPS.map((s) => s.status), "completed"];

export type StepState = "done" | "active" | "idle";

/**
 * The display state of one timeline step given the run's current status.
 *
 * A step is `done` once the run has moved past it, `active` while the run is on it,
 * and `idle` before it is reached. On a completed run every step reads `done`; a
 * failed/cancelled run leaves the reached-so-far steps `done` and the rest `idle`
 * (no step is shown as perpetually spinning).
 */
export function runStepState(current: RunStatus, step: RunStatus): StepState {
  if (current === "completed") return "done";
  // failed/cancelled: the run row records only the current status, not where it
  // stopped, so no step is claimed done — the error is surfaced separately.
  if (current === "failed" || current === "cancelled") return "idle";
  const curIdx = _STEP_ORDER.indexOf(current);
  const stepIdx = _STEP_ORDER.indexOf(step);
  if (curIdx < 0 || stepIdx < 0) return "idle";
  if (stepIdx < curIdx) return "done";
  if (stepIdx === curIdx) return "active";
  return "idle";
}

/**
 * Subscribe to a run's SSE stream. `onState` fires for each named-state frame;
 * `onDone` fires once the run reaches a terminal state (or the stream errors),
 * carrying the final run if known. Returns an unsubscribe function.
 */
export function subscribeModelRunEvents(
  runId: string,
  handlers: {
    onState: (run: ModelRun) => void;
    onDone?: (run: ModelRun | null) => void;
    onError?: (message: string) => void;
  },
): () => void {
  const source = new EventSource(`/api/model-runs/${encodeURIComponent(runId)}/events`);
  let last: ModelRun | null = null;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    source.close();
  };

  source.addEventListener("state", (ev) => {
    try {
      const run = JSON.parse((ev as MessageEvent).data) as ModelRun;
      last = run;
      handlers.onState(run);
      if (isTerminal(run.status)) {
        close();
        handlers.onDone?.(run);
      }
    } catch {
      /* ignore malformed frame */
    }
  });

  source.addEventListener("error", (ev) => {
    try {
      const data = (ev as MessageEvent).data;
      if (data) {
        const body = JSON.parse(data) as { detail?: string };
        handlers.onError?.(body.detail ?? "stream error");
      }
    } catch {
      /* native EventSource error events have no data */
    }
    // A transient network error is retried by EventSource itself; only treat a
    // closed connection with no terminal state as done.
    if (source.readyState === EventSource.CLOSED && !closed) {
      close();
      handlers.onDone?.(last);
    }
  });

  return close;
}
