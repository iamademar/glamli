/**
 * useModelRun resolution tests — the fix for the "stuck on Running…" hang.
 *
 * The Run stage must never silently do nothing: when the store lacks the plan id it
 * resolves the confirmed plan from the backend by datasetId and starts a run; when
 * there is no confirmed plan it reports a `notReady` state (so the stage shows a Setup
 * prompt) rather than an endless spinner. API + SSE modules are mocked — no network,
 * no EventSource.
 */
import { type ReactNode } from "react";

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExperimentPlan, ModelRun } from "@/api/types";
import { useModelRun } from "@/features/run/useModelRun";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";
import { makeFile } from "@/mocks/schema";

const getLatestExperimentPlan = vi.fn();
const startModelRun = vi.fn();
const getModelRun = vi.fn();
const retryModelRun = vi.fn();
const subscribeModelRunEvents = vi.fn((_id?: string, _handlers?: unknown) => () => {});

const emit = vi.fn();
vi.mock("@/lib/telemetryClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/telemetryClient")>()),
  emit: (name: string, payload?: unknown, opts?: unknown) => emit(name, payload, opts),
}));

vi.mock("@/api/experimentPlans", () => ({
  getLatestExperimentPlan: (id: string) => getLatestExperimentPlan(id),
}));
vi.mock("@/api/modelRuns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/modelRuns")>();
  return {
    ...actual, // keep RUN_STEPS / runStepState / isTerminal real
    startModelRun: (arg: unknown) => startModelRun(arg),
    getModelRun: (arg: unknown) => getModelRun(arg),
    retryModelRun: (arg: unknown) => retryModelRun(arg),
    cancelModelRun: vi.fn(),
    subscribeModelRunEvents: (id: string, handlers: unknown) =>
      subscribeModelRunEvents(id, handlers),
  };
});

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/run"]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

/** A wrapper bound to a caller-supplied client, so a test can spy on invalidation. */
function wrapperWith(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/run"]}>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  };
}

const plan = (over: Partial<ExperimentPlan> = {}): ExperimentPlan => ({
  id: "expplan_x_v1",
  datasetId: "dataset_1",
  version: 1,
  taskType: "classification",
  targetColumn: "churned",
  excludedColumns: [],
  preprocessingSteps: [],
  preprocessingRationale: {},
  recommendedPreprocessingSteps: [],
  recommendedPreprocessingRationale: {},
  candidateModelIds: ["baseline", "interpretable_tree"],
  recommendedModelIds: ["baseline", "interpretable_tree"],
  presetModelIds: {},
  presetDescriptions: {},
  activePreset: null,
  evaluationMethod: "cross_validation",
  cvFolds: 10,
  splitSeed: 42,
  splitTrainPercent: 66.0,
  splitPreserveOrder: false,
  recommendedEvaluationMethod: "cross_validation",
  primaryMetric: "accuracy",
  recommendedPrimaryMetric: "accuracy",
  secondaryMetrics: [],
  rationale: null,
  limitations: [],
  requiresUserConfirmation: true,
  confirmed: true,
  ...over,
});

const queuedRun: ModelRun = {
  id: "modelrun_1",
  experimentPlanId: "expplan_x_v1",
  datasetId: "dataset_1",
  studySessionId: "session_test",
  status: "queued",
  stage: "queued",
  errorCode: null,
  errorMessage: null,
  report: null,
  candidates: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.getState().clear();
  useWorkflowStore.getState().reset();
  // A parsed file with a real datasetId + an active session, but NO stored plan id.
  const file = { ...makeFile("customer_churn", { id: "f1" }), datasetId: "dataset_1" };
  useWorkflowStore.setState({ files: [file] });
  useSessionStore.setState({ studySessionId: "session_test", ready: true });
});
afterEach(() => {
  useSessionStore.getState().clear();
  useWorkflowStore.getState().reset();
});

describe("useModelRun resolution", () => {
  it("resolves a confirmed plan from the backend and starts a run", async () => {
    getLatestExperimentPlan.mockResolvedValue(plan({ confirmed: true }));
    startModelRun.mockResolvedValue(queuedRun);

    const { result } = renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(startModelRun).toHaveBeenCalled());
    expect(getLatestExperimentPlan).toHaveBeenCalledWith("dataset_1");
    expect(startModelRun).toHaveBeenCalledWith({
      experimentPlanId: "expplan_x_v1",
      studySessionId: "session_test",
      idempotencyKey: "run_session_test_expplan_x_v1",
    });
    // Not a notReady/hung state — it subscribed to the stream.
    await waitFor(() => expect(subscribeModelRunEvents).toHaveBeenCalled());
    expect(result.current.notReady).toBe(false);
    // The store was backfilled so a refresh is cheap.
    expect(useWorkflowStore.getState().experimentPlanId).toBe("expplan_x_v1");
  });

  it("invalidates the chat history after starting a run, so the seeded Run welcome surfaces", async () => {
    // Creating the run seeds the Stage 4 welcome backend-side; useStageTranscript
    // already fetched the history on stage entry (before the POST), so the run start
    // must invalidate that query to pull the just-seeded welcome in on this visit.
    getLatestExperimentPlan.mockResolvedValue(plan({ confirmed: true }));
    startModelRun.mockResolvedValue(queuedRun);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, "invalidateQueries");

    renderHook(() => useModelRun(), { wrapper: wrapperWith(client) });

    await waitFor(() => expect(startModelRun).toHaveBeenCalled());
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ["chatHistory", "session_test"],
      }),
    );
  });

  it("reports notReady (not a spinner) when the latest plan is unconfirmed", async () => {
    getLatestExperimentPlan.mockResolvedValue(plan({ confirmed: false }));

    const { result } = renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(result.current.notReady).toBe(true));
    expect(result.current.notReadyReason).toMatch(/confirm/i);
    expect(startModelRun).not.toHaveBeenCalled();
  });

  it("reports notReady when the dataset has no plan at all", async () => {
    getLatestExperimentPlan.mockResolvedValue(null);

    const { result } = renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(result.current.notReady).toBe(true));
    expect(result.current.notReadyReason).toMatch(/Setup/i);
    expect(startModelRun).not.toHaveBeenCalled();
  });

  it("resumes a stored run without resolving a plan", async () => {
    useWorkflowStore.setState({ runId: "modelrun_1" });
    getModelRun.mockResolvedValue({ ...queuedRun, status: "training_candidates" });

    renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(getModelRun).toHaveBeenCalledWith("modelrun_1"));
    expect(getLatestExperimentPlan).not.toHaveBeenCalled();
    expect(startModelRun).not.toHaveBeenCalled();
  });

  it("shows a recovered completed run without starting a new one", async () => {
    // Reopening a project rehydrates runId from the server (ProjectGate). The stage
    // must re-read that finished run, not POST — reopening never retrains.
    useWorkflowStore.setState({ runId: "modelrun_1" });
    getModelRun.mockResolvedValue({
      ...queuedRun,
      status: "completed",
      report: { selectedModelId: "interpretable_tree" },
    } as unknown as ModelRun);

    const { result } = renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(result.current.done).toBe(true));
    expect(startModelRun).not.toHaveBeenCalled();
    expect(getLatestExperimentPlan).not.toHaveBeenCalled();
    // A finished run has nothing left to stream.
    expect(subscribeModelRunEvents).not.toHaveBeenCalled();
    expect(useWorkflowStore.getState().runDone).toBe(true);
    // …and it is not reported as freshly started.
    expect(emit).not.toHaveBeenCalledWith("training.started", expect.anything(), expect.anything());
  });

  it("does not emit training.started when the POST returns an already-finished run", async () => {
    // create_run is idempotent on (session, plan) with no status filter, so it can
    // hand back a completed run. Counting that as a new training start would be
    // false study telemetry.
    getLatestExperimentPlan.mockResolvedValue(plan({ confirmed: true }));
    startModelRun.mockResolvedValue({
      ...queuedRun,
      status: "completed",
      report: { selectedModelId: "baseline" },
    } as unknown as ModelRun);

    const { result } = renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(result.current.done).toBe(true));
    expect(emit).not.toHaveBeenCalledWith("training.started", expect.anything(), expect.anything());
    // The genuine completion events still fire.
    expect(emit).toHaveBeenCalledWith("training.completed", expect.anything(), expect.anything());
  });

  it("retry() posts for a failed run and follows the fresh run", async () => {
    // Resume a stored run that has already failed.
    useWorkflowStore.setState({ runId: "modelrun_1" });
    const failed: ModelRun = {
      ...queuedRun,
      status: "failed",
      errorCode: "NO_MODEL",
      errorMessage: "no candidate model could be trained and evaluated",
    };
    getModelRun.mockResolvedValue(failed);
    const fresh: ModelRun = { ...queuedRun, id: "modelrun_2", status: "queued" };
    retryModelRun.mockResolvedValue(fresh);

    const { result } = renderHook(() => useModelRun(), { wrapper });

    await waitFor(() => expect(result.current.failed).toBe(true));

    await act(async () => {
      result.current.retry();
      await Promise.resolve(); // let the retry promise chain settle
    });

    expect(retryModelRun).toHaveBeenCalledWith("modelrun_1");
    // The store now points at the fresh run; the effect resumes it (getModelRun called
    // again for the new id) so the UI follows the retry.
    await waitFor(() => expect(useWorkflowStore.getState().runId).toBe("modelrun_2"));
    await waitFor(() => expect(getModelRun).toHaveBeenCalledWith("modelrun_2"));
  });

  it("retry() is a no-op when the run has not failed", async () => {
    useWorkflowStore.setState({ runId: "modelrun_1" });
    getModelRun.mockResolvedValue({ ...queuedRun, status: "training_candidates" });

    const { result } = renderHook(() => useModelRun(), { wrapper });
    await waitFor(() => expect(getModelRun).toHaveBeenCalledWith("modelrun_1"));

    act(() => {
      result.current.retry();
    });
    expect(retryModelRun).not.toHaveBeenCalled();
  });

  it("starts the run once studySessionId hydrates AFTER mount (the stuck-Running bug)", async () => {
    // The session store re-derives async, so on a fresh /run load studySessionId is
    // undefined at first mount. The start effect must re-run and POST once it arrives —
    // not stay silently stuck. Store already holds a confirmed plan id.
    useSessionStore.getState().clear(); // no session at mount
    useWorkflowStore.setState({ experimentPlanId: "expplan_x_v1" });
    startModelRun.mockResolvedValue(queuedRun);

    renderHook(() => useModelRun(), { wrapper });

    // Nothing started yet — no session.
    await Promise.resolve();
    expect(startModelRun).not.toHaveBeenCalled();

    // Session hydrates.
    act(() => {
      useSessionStore.setState({ studySessionId: "session_test", ready: true });
    });

    await waitFor(() => expect(startModelRun).toHaveBeenCalledTimes(1));
    expect(startModelRun).toHaveBeenCalledWith({
      experimentPlanId: "expplan_x_v1",
      studySessionId: "session_test",
      idempotencyKey: "run_session_test_expplan_x_v1",
    });
  });
});
