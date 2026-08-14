/**
 * UploadStage's Continue flow in the additive-collection redesign. The dataset is
 * chosen and previewed client-side; nothing uploads until Continue. Clicking
 * Continue opens the required familiarity modal, and Submit runs the ordered
 * sequence: upload → record familiarity against the real dataset id → fire the
 * EDA checklist → advance to Domain. A return visit (dataset already in the store)
 * shows a read-only "already uploaded" card instead.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { DatasetProfile } from "@/api/datasets";
import { UploadStage } from "@/features/upload/UploadStage";
import { useWorkflowStore } from "@/store/workflowStore";
import { renderWithProviders, resetStores, seedChurnReal } from "@/test/renderWithProviders";

const PROFILE: DatasetProfile = {
  id: "dataset_test_001",
  status: "ready",
  name: "customer_churn.csv",
  size: "1.0 KB",
  rows: 3,
  cols: 2,
  blurb: "",
  columns: [
    { name: "age", type: "numeric" },
    { name: "churn", type: "categorical" },
  ],
  preview: [],
  classAttribute: "churn",
  summary: null,
  error: null,
};

const uploadDataset = vi.fn(() => Promise.resolve(PROFILE));
const putDatasetFamiliarity = vi.fn(() =>
  Promise.resolve({
    datasetId: "dataset_test_001",
    overallFamiliarity: "familiar",
    familiarityNote: null,
  } as never),
);
const requestEdaChecklist = vi.fn(() =>
  Promise.resolve({
    messageId: "msg_1",
    createdAt: "2026-01-01T00:00:00Z",
    checklist: { version: 1, datasetId: "dataset_test_001", fileName: "customer_churn.csv", intro: "…", items: [] },
  } as never),
);

vi.mock("@/api/datasets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasets")>();
  return { ...actual, uploadDataset: (...a: unknown[]) => uploadDataset(...(a as [])) };
});
vi.mock("@/api/datasetFamiliarity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasetFamiliarity")>();
  return { ...actual, putDatasetFamiliarity: (...a: unknown[]) => putDatasetFamiliarity(...(a as [])) };
});
vi.mock("@/api/edaChecklists", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/edaChecklists")>();
  return { ...actual, requestEdaChecklist: (...a: unknown[]) => requestEdaChecklist(...(a as [])) };
});

/**
 * A CSV File with a working .text() (jsdom's File/Blob lack it) — including on the
 * Blob returned by .slice(), which the preview reader uses for large files.
 */
function csvFile(name = "customer_churn.csv"): File {
  const body = "age,churn\n30,no\n40,yes\n50,no";
  const f = new File([body], name, { type: "text/csv" });
  Object.defineProperty(f, "text", { value: () => Promise.resolve(body), configurable: true });
  Object.defineProperty(f, "slice", {
    value: () => ({ text: () => Promise.resolve(body) }),
    configurable: true,
  });
  return f;
}

/** Choose a data file via the hidden multi-file input (the "Choose a file" path). */
function chooseFile(file: File) {
  const input = document.querySelector('input[type="file"]:not([webkitdirectory])') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

beforeEach(() => {
  resetStores();
  useWorkflowStore.setState({ files: [], merges: [], assumptions: {} });
  // A session must exist for the upload path.
  seedChurnReal(); // sets studySessionId; we clear the seeded files below
  useWorkflowStore.setState({ files: [], merges: [], assumptions: {} });
  uploadDataset.mockClear();
  putDatasetFamiliarity.mockClear();
  requestEdaChecklist.mockClear();
});
afterEach(() => {
  resetStores();
  vi.restoreAllMocks();
});

describe("UploadStage — additive collection Continue flow", () => {
  it("shows the verdict and Continue enables once a data file is chosen", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });

    // Empty state: Continue disabled.
    expect(screen.getByRole("button", { name: /Continue/i })).toBeDisabled();

    chooseFile(csvFile());

    await waitFor(() =>
      expect(screen.getByText(/as your dataset/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /Continue/i })).not.toBeDisabled();
    // Nothing uploaded just from choosing.
    expect(uploadDataset).not.toHaveBeenCalled();
  });

  it("does not open the familiarity modal until Continue is clicked", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    expect(await screen.findByRole("dialog", { name: /Your familiarity/i })).toBeInTheDocument();
  });

  it("uploads nothing until Continue — the whole privacy promise", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    // Still nothing posted — only the modal is open.
    expect(uploadDataset).not.toHaveBeenCalled();
  });

  it("on Submit: uploads, records familiarity against the real id, then fires the checklist", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    await waitFor(() => expect(uploadDataset).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(putDatasetFamiliarity).toHaveBeenCalled());
    const [datasetId, payload] = putDatasetFamiliarity.mock.calls.at(-1) as unknown as [
      string,
      { overallFamiliarity: string },
    ];
    expect(datasetId).toBe("dataset_test_001");
    expect(payload.overallFamiliarity).toBe("familiar");
    await waitFor(() => expect(requestEdaChecklist).toHaveBeenCalled());
    expect(requestEdaChecklist).toHaveBeenCalledWith(
      expect.objectContaining({ datasetId: "dataset_test_001" }),
    );
    // The store ends with exactly one real dataset.
    const files = useWorkflowStore.getState().files;
    expect(files).toHaveLength(1);
    expect(files[0].datasetId).toBe("dataset_test_001");
  });

  it("the familiarity modal is required (no close button, ignores Escape)", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    expect(screen.queryByRole("button", { name: /close/i })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("Submit is disabled until an option is picked", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    expect(screen.getByRole("button", { name: /Submit/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /I know some, but want help/i }));
    expect(screen.getByRole("button", { name: /Submit/i })).not.toBeDisabled();
    expect(uploadDataset).not.toHaveBeenCalled();
  });

  // The note is optional: picking a radio alone must be enough to submit. This is
  // the regression guard against the note ever becoming a de-facto requirement.
  it("Submit stays enabled with a radio picked and the note left blank", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    expect(screen.getByLabelText(/anything you.d like to add/i)).toHaveValue("");
    expect(screen.getByRole("button", { name: /Submit/i })).not.toBeDisabled();
  });

  it("sends the trimmed note when the user writes one", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.change(screen.getByLabelText(/anything you.d like to add/i), {
      target: { value: "  I know the customer columns  " },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    await waitFor(() => expect(putDatasetFamiliarity).toHaveBeenCalled());
    const [, payload] = putDatasetFamiliarity.mock.calls[0] as unknown as [
      string,
      { overallFamiliarity: string; familiarityNote?: string },
    ];
    expect(payload.familiarityNote).toBe("I know the customer columns");
  });

  it("omits familiarityNote entirely when the note is left blank", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.change(screen.getByLabelText(/anything you.d like to add/i), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    await waitFor(() => expect(putDatasetFamiliarity).toHaveBeenCalled());
    const [, payload] = putDatasetFamiliarity.mock.calls[0] as unknown as [
      string,
      { familiarityNote?: string },
    ];
    expect(payload.familiarityNote).toBeUndefined();
  });

  it("keeps the collection and lets the user retry when the upload fails", async () => {
    uploadDataset.mockRejectedValueOnce(new Error("network down"));
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    // The modal stays open with an error; nothing persisted; no navigation.
    await waitFor(() => expect(screen.getByText(/Upload failed|network down/i)).toBeInTheDocument());
    expect(putDatasetFamiliarity).not.toHaveBeenCalled();
    expect(useWorkflowStore.getState().files).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

/** A notes file with a working .text() for the notes-reader effect. */
function notesFile(name = "README.md", body = "revenue is in USD"): File {
  const f = new File([body], name, { type: "text/markdown" });
  Object.defineProperty(f, "text", { value: () => Promise.resolve(body), configurable: true });
  return f;
}
/** Add files via the multi-file input (both data and notes go through it). */
function chooseFiles(files: File[]) {
  const input = document.querySelector('input[type="file"]:not([webkitdirectory])') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
}

describe("UploadStage — slot layout", () => {
  it("renders the dataset slot collapsed by default and expands the preview on click", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);

    // Collapsed: the preview caption is not shown yet.
    expect(screen.queryByText(/exactly as they appear/i)).not.toBeInTheDocument();
    // The slot toggle is the button carrying the chip name.
    fireEvent.click(screen.getByRole("button", { name: /as your dataset/i }));
    await waitFor(() => expect(screen.getByText(/exactly as they appear/i)).toBeInTheDocument());
  });

  it("shows the notes ask when a dataset but no notes are held, and hides it on decline", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);

    expect(screen.getByText(/Do you have a README or notes file/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /I don't have one/i }));
    await waitFor(() =>
      expect(screen.queryByText(/Do you have a README or notes file/i)).not.toBeInTheDocument(),
    );
  });

  it("classifies a held notes file into the metadata slot", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    chooseFiles([csvFile(), notesFile()]);
    // Notes noun is tier-varied (ROLE_NOUN); the mocked user is intermediate.
    await screen.findByText(/as your column documentation/i);
    // The ask is gone once a note is held.
    expect(screen.queryByText(/Do you have a README or notes file/i)).not.toBeInTheDocument();
  });

  it("'Use this one' switches the chosen dataset from the held list", async () => {
    renderWithProviders(<UploadStage />, { route: "/upload" });
    // Two CSVs — the bigger auto-wins; switch to the other via the held list.
    const big = csvFile("sales.csv");
    const small = new File(["a,b\n1,2"], "tiny.csv", { type: "text/csv" });
    Object.defineProperty(small, "text", { value: () => Promise.resolve("a,b\n1,2"), configurable: true });
    Object.defineProperty(small, "slice", { value: () => ({ text: () => Promise.resolve("a,b\n1,2") }), configurable: true });
    chooseFiles([big, small]);
    await screen.findByText(/as your dataset/i);

    // Initially learning from the bigger sales.csv (shown in the slot chip).
    expect(screen.getByText("sales.csv")).toBeInTheDocument();

    // Open the "N files available" list, then use the smaller file.
    fireEvent.click(screen.getByRole("button", { name: /files available/i }));
    const useButtons = await screen.findAllByRole("button", { name: /Use this one/i });
    fireEvent.click(useButtons[0]);

    // After switching, tiny.csv is the chosen dataset: it appears in the slot
    // chip (a <strong>) in addition to its held-list row.
    await waitFor(() =>
      expect(screen.getAllByText("tiny.csv").some((el) => el.tagName === "STRONG")).toBe(true),
    );
  });
});

describe("UploadStage — return visit", () => {
  it("shows a read-only 'already uploaded' card when a dataset is already in the store", async () => {
    seedChurnReal(); // one real file with a datasetId
    renderWithProviders(<UploadStage />, { route: "/upload" });

    expect(await screen.findByText(/I learned from/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start over/i })).toBeInTheDocument();
    // No dropzone, no Continue.
    expect(screen.queryByText(/Drop your file or folder/i)).not.toBeInTheDocument();
  });

  it("Start over goes to the dashboard", async () => {
    seedChurnReal();
    renderRouted();
    await screen.findByText(/I learned from/i);

    fireEvent.click(screen.getByRole("button", { name: /Start over/i }));
    // Leaves the project for the dashboard; the store is left as-is (the project
    // resumes when reopened), so we assert the navigation, not a store clear.
    expect(await screen.findByTestId("dashboard-probe")).toBeInTheDocument();
  });
});

// A location probe on the Explore route — asserts where Continue navigates. Renders
// UploadStage inside real project-scoped routes (renderWithProviders can't declare
// the :projectId/explore routes) so useParams resolves projectId and the navigation
// lands on a matching route.
function ExploreProbe() {
  const location = useLocation();
  return <div data-testid="explore-probe">{location.search}</div>;
}

function DashboardProbe() {
  return <div data-testid="dashboard-probe">dashboard</div>;
}

function renderRouted() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/projects/project_test/upload"]}>
        <Routes>
          <Route path="/projects/:projectId/upload" element={<UploadStage />} />
          <Route path="/projects/:projectId/upload/explore" element={<ExploreProbe />} />
          <Route path="/dashboard" element={<DashboardProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("UploadStage — Continue lands on Explore, not Domain", () => {
  it("navigates to /upload/explore?file=… after a successful Submit", async () => {
    renderRouted();
    chooseFile(csvFile());
    await screen.findByText(/as your dataset/i);
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    // The Explore route renders, carrying the chosen file in ?file=.
    const probe = await screen.findByTestId("explore-probe");
    expect(probe.textContent).toContain("file=customer_churn.csv");
  });

  it("offers Explore and Continue-to-Domain on a return visit", async () => {
    seedChurnReal();
    renderRouted();
    await screen.findByText(/I learned from/i);

    expect(screen.getByRole("button", { name: /Explore your data/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Continue to Domain/i })).toBeInTheDocument();

    // Explore navigates to the report for the uploaded file.
    fireEvent.click(screen.getByRole("button", { name: /Explore your data/i }));
    const probe = await screen.findByTestId("explore-probe");
    expect(probe.textContent).toContain("file=customer_churn.csv");
  });
});
