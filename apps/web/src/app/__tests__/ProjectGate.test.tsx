/**
 * ProjectGate — boots the route's project: opens/resumes its session, syncs
 * rail progress up from the server, and resets persisted per-project state when
 * the route's project differs from the one the workflow blob belongs to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";

import { renderWithProviders, resetStores, seedChurn } from "@/test/renderWithProviders";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

const openProject = vi.fn();
vi.mock("@/api/projects", () => ({
  openProject: (id: string) => openProject(id),
}));
vi.mock("@/api/chat", () => ({
  fetchChatHistory: () => Promise.resolve([]),
}));

const getWorkflow = vi.fn();
vi.mock("@/api/sessions", () => ({
  getWorkflow: (id: string) => getWorkflow(id),
}));
const getDatasetProfile = vi.fn();
vi.mock("@/api/datasets", async (importOriginal) => ({
  // Keep the real profileToParsedFile — the mapping it performs is exactly what
  // these tests are asserting on.
  ...(await importOriginal<typeof import("@/api/datasets")>()),
  getDatasetProfile: (id: string) => getDatasetProfile(id),
}));
const getDomainSpecification = vi.fn();
vi.mock("@/api/domainSpecifications", () => ({
  getDomainSpecification: (id: string) => getDomainSpecification(id),
}));
const getColumnDescriptions = vi.fn();
vi.mock("@/api/columnDescriptions", () => ({
  getColumnDescriptions: (id: string) => getColumnDescriptions(id),
}));

import { ProjectGate } from "@/app/ProjectGate";

/** A minimal ready DatasetProfile, the shape profileToParsedFile consumes. */
function profileFor(datasetId: string) {
  return {
    id: datasetId,
    status: "ready",
    name: "customer_churn.csv",
    size: "1.2 MB",
    rows: 1000,
    cols: 2,
    blurb: "A churn dataset.",
    columns: [
      { name: "tenure", type: "numeric", wekaType: "numeric" },
      { name: "churned", type: "categorical", wekaType: "nominal" },
    ],
    preview: [["12", "yes"]],
  };
}

/** No artefacts resolved — a session that has not uploaded anything yet. */
const EMPTY_WORKFLOW = {
  currentStage: "upload",
  allowedTransitions: [],
  blocked: {},
  datasetId: null,
  experimentPlanId: null,
  modelRunId: null,
};

function sessionFor(projectId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `session_for_${projectId}`,
    participantCode: "user_1",
    projectId,
    condition: "GLAMLI",
    datasetId: null,
    currentStage: "upload",
    status: "active",
    startedAt: "2026-07-03T00:00:00Z",
    completedAt: null,
    resumed: false,
    ...overrides,
  };
}

function renderGate(projectId: string) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/projects/:projectId/*"
        element={
          <ProjectGate>
            <div>project content</div>
          </ProjectGate>
        }
      />
    </Routes>,
    { route: `/projects/${projectId}/upload` },
  );
}

beforeEach(() => {
  resetStores();
  openProject.mockReset();
  // Default: nothing to rehydrate. Tests that exercise recovery override this.
  getWorkflow.mockReset().mockResolvedValue(EMPTY_WORKFLOW);
  getDatasetProfile.mockReset();
  getDomainSpecification.mockReset().mockResolvedValue(null);
  getColumnDescriptions.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  resetStores();
  vi.restoreAllMocks();
});

describe("ProjectGate", () => {
  it("opens the route's project and populates the session store", async () => {
    openProject.mockResolvedValue(sessionFor("project_1", { currentStage: "setup" }));
    renderGate("project_1");

    expect(await screen.findByText("project content")).toBeInTheDocument();
    expect(openProject).toHaveBeenCalledWith("project_1");
    const session = useSessionStore.getState();
    expect(session.studySessionId).toBe("session_for_project_1");
    expect(session.projectId).toBe("project_1");
    // Rail progress synced UP from the server's current_stage (setup = 3).
    expect(useWorkflowStore.getState().maxStage).toBe(3);
    expect(useWorkflowStore.getState().projectId).toBe("project_1");
  });

  it("does not leak project A's files into project B", async () => {
    seedChurn();
    useWorkflowStore.setState({ projectId: "project_OLD" });
    expect(useWorkflowStore.getState().files).toHaveLength(1);

    // project_NEW has nothing of its own, so nothing is rehydrated over the reset.
    openProject.mockResolvedValue(sessionFor("project_NEW"));
    renderGate("project_NEW");

    await screen.findByText("project content");
    await waitFor(() => {
      expect(useWorkflowStore.getState().projectId).toBe("project_NEW");
    });
    expect(useWorkflowStore.getState().files).toEqual([]);
    expect(useWorkflowStore.getState().maxStage).toBe(1);
  });

  it("rehydrates files and artefact ids from the server after a reset", async () => {
    // The reported bug: train a model, visit the dashboard/another project, come
    // back, and /run showed "Nothing to run yet." over a finished model.
    seedChurn();
    useWorkflowStore.setState({ projectId: "project_OLD" });

    openProject.mockResolvedValue(sessionFor("project_NEW", { currentStage: "run" }));
    getWorkflow.mockResolvedValue({
      ...EMPTY_WORKFLOW,
      currentStage: "run",
      datasetId: "dataset_1",
      experimentPlanId: "expplan_1",
      modelRunId: "run_1",
    });
    getDatasetProfile.mockResolvedValue(profileFor("dataset_1"));

    renderGate("project_NEW");
    await screen.findByText("project content");

    const s = useWorkflowStore.getState();
    expect(s.files).toHaveLength(1);
    expect(s.files[0].datasetId).toBe("dataset_1");
    expect(s.files[0].status).toBe("parsed");
    expect(s.experimentPlanId).toBe("expplan_1");
    // The run id is what lets useModelRun resume rather than POST a fresh run.
    expect(s.runId).toBe("run_1");
    expect(s.runDone).toBe(true);
  });

  it("restores the confirmed domain choices under composite column keys", async () => {
    openProject.mockResolvedValue(sessionFor("project_1"));
    getWorkflow.mockResolvedValue({
      ...EMPTY_WORKFLOW,
      datasetId: "dataset_1",
    });
    getDatasetProfile.mockResolvedValue(profileFor("dataset_1"));
    getDomainSpecification.mockResolvedValue({
      datasetId: "dataset_1",
      version: 2,
      taskType: "classification",
      targetColumn: "churned",
      excludedColumns: ["tenure"],
      excludedReasons: [],
      possibleLeakageColumns: [],
      possibleLeakageReasons: [],
      assumptions: ["flattened, unkeyed — not restored from here"],
      businessGoal: null,
      columns: [{ name: "tenure", role: "excluded", typeOverride: "nominal", bins: 5 }],
      successPriority: null,
      costlyFalsePositive: null,
      costlyFalseNegative: null,
    });
    getColumnDescriptions.mockResolvedValue({
      descriptions: { tenure: "Months as a customer.", churned: "" },
      welcomeCreated: false,
    });

    renderGate("project_1");
    await screen.findByText("project content");

    // The server speaks plain column names; the store keys everything fileId:col.
    const s = useWorkflowStore.getState();
    expect(s.taskType).toBe("classification");
    expect(s.targetCol).toBe("rehydrated-dataset_1:churned");
    expect(s.excludedCols).toEqual(["rehydrated-dataset_1:tenure"]);
    expect(s.typeOverrides).toEqual({ "rehydrated-dataset_1:tenure": "nominal" });
    expect(s.typeOverrideOptions).toEqual({ "rehydrated-dataset_1:tenure": { bins: 5 } });
    // Per-column notes come from the keyed descriptions cache; blank ones stay absent.
    expect(s.assumptions).toEqual({
      "rehydrated-dataset_1:tenure": ["Months as a customer."],
    });
  });

  it("skips a dataset that is not ready", async () => {
    // profileToParsedFile stamps status "parsed" unconditionally, so a still-
    // uploading or failed dataset must not be presented as usable.
    openProject.mockResolvedValue(sessionFor("project_1"));
    getWorkflow.mockResolvedValue({ ...EMPTY_WORKFLOW, datasetId: "dataset_1" });
    getDatasetProfile.mockResolvedValue({
      ...profileFor("dataset_1"),
      status: "failed",
    });

    renderGate("project_1");
    await screen.findByText("project content");

    expect(useWorkflowStore.getState().files).toEqual([]);
  });

  it("does not refetch when working state survived the navigation", async () => {
    seedChurn();
    useWorkflowStore.setState({ projectId: "project_1" });

    openProject.mockResolvedValue(sessionFor("project_1"));
    renderGate("project_1");

    await screen.findByText("project content");
    expect(getWorkflow).not.toHaveBeenCalled();
  });

  it("renders children even when rehydration fails", async () => {
    // A stage's own empty state is an acceptable fallback; boot must never hang,
    // which also proves the spinner flag clears on the rejection path.
    openProject.mockResolvedValue(sessionFor("project_1"));
    getWorkflow.mockRejectedValue(new Error("boom"));

    renderGate("project_1");
    expect(await screen.findByText("project content")).toBeInTheDocument();
  });

  it("keeps persisted workflow state when reopening the same project", async () => {
    seedChurn();
    useWorkflowStore.setState({ projectId: "project_1" });

    openProject.mockResolvedValue(sessionFor("project_1"));
    renderGate("project_1");

    await screen.findByText("project content");
    // A refresh on the same project restores progress instead of wiping it.
    expect(useWorkflowStore.getState().files).toHaveLength(1);
    expect(useWorkflowStore.getState().maxStage).toBe(5);
  });

  it("shows a retry card when the open fails", async () => {
    openProject.mockRejectedValue(new Error("boom"));
    renderGate("project_1");

    // The gate retries once (with backoff) before surfacing the error card.
    expect(
      await screen.findByText("Couldn’t open this project", undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByText("project content")).not.toBeInTheDocument();
  });
});
