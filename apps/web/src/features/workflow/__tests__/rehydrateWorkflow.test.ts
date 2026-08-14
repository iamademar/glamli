/**
 * rehydrateWorkflow — rebuilding the workflow store from the server after the
 * sessionStorage-backed working state was reset (fresh tab, or reopening a project
 * after visiting another one).
 *
 * The behaviour under test that the ProjectGate suite cannot isolate: the
 * plain-name -> `fileId:col` re-keying, and the partial-state paths where a session
 * only got as far as Upload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWorkflowStore } from "@/store/workflowStore";

const getWorkflow = vi.fn();
vi.mock("@/api/sessions", () => ({ getWorkflow: (id: string) => getWorkflow(id) }));
const getDatasetProfile = vi.fn();
vi.mock("@/api/datasets", async (importOriginal) => ({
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

import { rehydrateWorkflow, rehydratedFileId } from "../rehydrateWorkflow";

const READY_PROFILE = {
  id: "dataset_1",
  status: "ready",
  name: "churn.csv",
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

const NOTHING = {
  currentStage: "upload",
  allowedTransitions: [],
  blocked: {},
  datasetId: null,
  experimentPlanId: null,
  modelRunId: null,
};

beforeEach(() => {
  useWorkflowStore.getState().reset();
  getWorkflow.mockReset().mockResolvedValue(NOTHING);
  getDatasetProfile.mockReset().mockResolvedValue(READY_PROFILE);
  getDomainSpecification.mockReset().mockResolvedValue(null);
  getColumnDescriptions.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  useWorkflowStore.getState().reset();
});

describe("rehydrateWorkflow", () => {
  it("does nothing when the session has no dataset yet", async () => {
    await rehydrateWorkflow("session_1");

    expect(getDatasetProfile).not.toHaveBeenCalled();
    expect(useWorkflowStore.getState().files).toEqual([]);
  });

  it("rebuilds the file under a deterministic id", async () => {
    getWorkflow.mockResolvedValue({ ...NOTHING, datasetId: "dataset_1" });

    await rehydrateWorkflow("session_1");

    const { files } = useWorkflowStore.getState();
    expect(files).toHaveLength(1);
    expect(files[0].id).toBe(rehydratedFileId("dataset_1"));
    expect(files[0].datasetId).toBe("dataset_1");
    // Stability matters: this id prefixes every composite key in the store, so a
    // second rehydration must reproduce the same keys rather than orphan them.
    expect(rehydratedFileId("dataset_1")).toBe(rehydratedFileId("dataset_1"));
  });

  it("re-keys the confirmed target and exclusions onto the new file id", async () => {
    getWorkflow.mockResolvedValue({ ...NOTHING, datasetId: "dataset_1" });
    getDomainSpecification.mockResolvedValue({
      datasetId: "dataset_1",
      version: 1,
      taskType: "classification",
      targetColumn: "churned",
      excludedColumns: ["tenure"],
      excludedReasons: [],
      possibleLeakageColumns: [],
      possibleLeakageReasons: [],
      assumptions: [],
      businessGoal: null,
      columns: [],
      successPriority: null,
      costlyFalsePositive: null,
      costlyFalseNegative: null,
    });

    await rehydrateWorkflow("session_1");

    const s = useWorkflowStore.getState();
    const fid = rehydratedFileId("dataset_1");
    expect(s.taskType).toBe("classification");
    expect(s.targetCol).toBe(`${fid}:churned`);
    expect(s.excludedCols).toEqual([`${fid}:tenure`]);
    // The re-keyed target must match a real column of the rebuilt file, or the
    // Domain stage silently shows no selection.
    expect(s.files[0].columns.some((c) => `${fid}:${c.name}` === s.targetCol)).toBe(true);
  });

  it("carries only the type-override refinements that were actually set", async () => {
    getWorkflow.mockResolvedValue({ ...NOTHING, datasetId: "dataset_1" });
    getDomainSpecification.mockResolvedValue({
      datasetId: "dataset_1",
      version: 1,
      taskType: null,
      targetColumn: null,
      excludedColumns: [],
      excludedReasons: [],
      possibleLeakageColumns: [],
      possibleLeakageReasons: [],
      assumptions: [],
      businessGoal: null,
      columns: [
        { name: "tenure", role: "feature", typeOverride: "nominal", bins: 5 },
        // No refinements: must not pin defaults the backend is free to choose.
        { name: "churned", role: "target", typeOverride: "nominal" },
      ],
      successPriority: null,
      costlyFalsePositive: null,
      costlyFalseNegative: null,
    });

    await rehydrateWorkflow("session_1");

    const fid = rehydratedFileId("dataset_1");
    const s = useWorkflowStore.getState();
    expect(s.typeOverrides).toEqual({
      [`${fid}:tenure`]: "nominal",
      [`${fid}:churned`]: "nominal",
    });
    expect(s.typeOverrideOptions).toEqual({ [`${fid}:tenure`]: { bins: 5 } });
  });

  it("restores per-column notes from the keyed descriptions cache", async () => {
    // Not from the spec: buildSnapshot flattens notes into one unkeyed list on save,
    // so which column each belonged to is unrecoverable from there.
    getWorkflow.mockResolvedValue({ ...NOTHING, datasetId: "dataset_1" });
    getColumnDescriptions.mockResolvedValue({
      descriptions: { tenure: "Months as a customer.", churned: "   " },
      welcomeCreated: false,
    });

    await rehydrateWorkflow("session_1");

    const fid = rehydratedFileId("dataset_1");
    expect(useWorkflowStore.getState().assumptions).toEqual({
      [`${fid}:tenure`]: ["Months as a customer."],
    });
  });

  it("marks the run done so the stage renders results instead of starting one", async () => {
    getWorkflow.mockResolvedValue({
      ...NOTHING,
      datasetId: "dataset_1",
      experimentPlanId: "expplan_1",
      modelRunId: "run_1",
    });

    await rehydrateWorkflow("session_1");

    const s = useWorkflowStore.getState();
    expect(s.experimentPlanId).toBe("expplan_1");
    expect(s.runId).toBe("run_1");
    expect(s.runDone).toBe(true);
  });

  it("ignores a dataset that is not ready", async () => {
    getWorkflow.mockResolvedValue({ ...NOTHING, datasetId: "dataset_1" });
    getDatasetProfile.mockResolvedValue({ ...READY_PROFILE, status: "uploading" });

    await rehydrateWorkflow("session_1");

    expect(useWorkflowStore.getState().files).toEqual([]);
    expect(getDomainSpecification).not.toHaveBeenCalled();
  });

  it("still restores the dataset when no domain spec was ever confirmed", async () => {
    getWorkflow.mockResolvedValue({ ...NOTHING, datasetId: "dataset_1" });
    getDomainSpecification.mockResolvedValue(null);

    await rehydrateWorkflow("session_1");

    const s = useWorkflowStore.getState();
    expect(s.files).toHaveLength(1);
    expect(s.targetCol).toBeNull();
    expect(s.taskType).toBeNull();
  });
});
