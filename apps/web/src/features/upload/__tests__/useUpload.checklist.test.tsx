/**
 * Covers the Continue-time upload path (`runUpload`) plus the proactive EDA
 * checklist trigger. In the additive-collection redesign the CSV is parsed and
 * previewed client-side, so there is no placeholder / rAF parse animation /
 * classify step: `runUpload` POSTs the chosen file, writes exactly ONE finalized
 * ParsedFile into the store (the single-dataset shape downstream reads), and
 * returns it. The chat "analyzing…" indicator turns on during the upload and is
 * handed off to `maybeShowEdaChecklist` (which UploadStage calls right after,
 * once familiarity is answered).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatasetProfile } from "@/api/datasets";
import type { EdaChecklistResponse } from "@/api/edaChecklists";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

const PROFILE: DatasetProfile = {
  id: "dataset_test123",
  status: "ready",
  name: "bank-full.csv",
  size: "4.5 MB",
  rows: 45211,
  cols: 2,
  blurb: "",
  columns: [
    { name: "age", type: "numeric" },
    { name: "y", type: "categorical" },
  ],
  preview: [],
  classAttribute: "y",
  summary: null,
  error: null,
};

const CHECKLIST_RESPONSE: EdaChecklistResponse = {
  messageId: "msg_checklist_1",
  createdAt: "2026-07-03T10:00:00Z",
  checklist: {
    version: 1,
    datasetId: "dataset_test123",
    fileName: "bank-full.csv",
    intro: "Before building a model, see if you can answer these four questions:",
    items: [
      { key: "contents", question: "What information is in the dataset?", facts: ["45,211 rows and 2 columns."], attention: false, link: "overview" },
      { key: "trust", question: "Is the data quality good?", facts: ["No missing values were detected."], attention: false, link: "preview" },
      { key: "fields", question: "What does each column look like?", facts: [], attention: false, link: "visualization" },
      { key: "relationships", question: "How are the columns connected?", facts: [], attention: false, link: "technical" },
    ],
  },
};

const uploadDataset = vi.fn();
const requestEdaChecklist = vi.fn();

vi.mock("@/api/datasets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasets")>();
  return { ...actual, uploadDataset: (...a: unknown[]) => uploadDataset(...a) };
});
vi.mock("@/api/edaChecklists", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/edaChecklists")>();
  return { ...actual, requestEdaChecklist: (...a: unknown[]) => requestEdaChecklist(...a) };
});

beforeEach(() => {
  useWorkflowStore.setState({ files: [], merges: [], assumptions: {} });
  useAssistantStore.getState().clear();
  useSessionStore.setState({ studySessionId: "session_test" });
  uploadDataset.mockReset();
  requestEdaChecklist.mockReset();
  requestEdaChecklist.mockResolvedValue(CHECKLIST_RESPONSE);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const csv = () => new File(["age,y\n1,no"], "bank-full.csv", { type: "text/csv" });

describe("useUpload.runUpload + proactive EDA checklist", () => {
  it("uploads on demand, stores one finalized file, and fires the checklist", async () => {
    uploadDataset.mockResolvedValue(PROFILE);

    const { useUpload } = await import("../useUpload");
    const { result } = renderHook(() => useUpload());

    let finalized!: Awaited<ReturnType<typeof result.current.runUpload>>;
    await act(async () => {
      finalized = await result.current.runUpload(csv(), null);
    });

    // Exactly one real ParsedFile lands in the store, parsed, with the datasetId.
    const files = useWorkflowStore.getState().files;
    expect(files).toHaveLength(1);
    expect(files[0].datasetId).toBe("dataset_test123");
    expect(files[0].status).toBe("parsed");
    expect(finalized.datasetId).toBe("dataset_test123");

    // runUpload released its own indicator increment once the upload settled.
    expect(useAssistantStore.getState().pendingCount).toBe(0);

    // UploadStage calls this once familiarity is confirmed answered; it owns its
    // own indicator increment for the checklist request.
    const { maybeShowEdaChecklist } = await import("../useUpload");
    act(() => maybeShowEdaChecklist("dataset_test123"));

    expect(requestEdaChecklist).toHaveBeenCalledTimes(1);
    expect(requestEdaChecklist).toHaveBeenCalledWith({
      datasetId: "dataset_test123",
      studySessionId: "session_test",
      stage: "upload",
    });

    await waitFor(() => expect(useAssistantStore.getState().messages).toHaveLength(1));
    const messages = useAssistantStore.getState().messages;
    expect(messages[0].id).toBe("msg_checklist_1");
    expect(messages[0].card?.items).toHaveLength(4);
    await waitFor(() => expect(useAssistantStore.getState().pendingCount).toBe(0));
  });

  it("throws and releases the indicator when the upload fails; nothing is stored", async () => {
    uploadDataset.mockRejectedValue(new Error("network"));

    const { useUpload } = await import("../useUpload");
    const { result } = renderHook(() => useUpload());

    await act(async () => {
      await expect(result.current.runUpload(csv(), null)).rejects.toThrow(/network|Upload failed/);
    });

    expect(useWorkflowStore.getState().files).toHaveLength(0);
    expect(useAssistantStore.getState().pendingCount).toBe(0);
    expect(requestEdaChecklist).not.toHaveBeenCalled();
  });
});
