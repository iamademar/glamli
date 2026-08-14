/**
 * ExploreView's familiarity gate. Normally UploadStage's own blocking modal
 * guarantees familiarity is answered before Explore is ever reached, but
 * Explore can also be reached directly (back button, deep link, refresh),
 * bypassing that. ExploreView re-shows the same required modal in that case
 * so explore-questions/narratives generation (which reads this dataset's
 * familiarity server-side) never fires against an unanswered dataset.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { DatasetProfile } from "@/api/datasets";
import { ExploreView } from "@/features/explore/ExploreView";
import { renderWithProviders, resetStores, seedChurnReal } from "@/test/renderWithProviders";

const PROFILE: DatasetProfile = {
  id: "dataset_test_001",
  status: "ready",
  name: "customer_churn.csv",
  size: "1 KB",
  rows: 1,
  cols: 1,
  blurb: "",
  columns: [{ name: "churned", type: "categorical" }],
  preview: [["yes"]],
  classAttribute: "churned",
  summary: null,
  error: null,
};

const getDatasetProfile = vi.fn((_id: string) => Promise.resolve(PROFILE));
vi.mock("@/api/datasets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasets")>();
  return {
    ...actual,
    getDatasetProfile: (...args: [string]) => getDatasetProfile(...args),
  };
});

const requestExploreQuestions = vi.fn(() => Promise.resolve({ columns: {}, tiles: {} }));
vi.mock("@/api/exploreQuestions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/exploreQuestions")>();
  return {
    ...actual,
    requestExploreQuestions: (...args: unknown[]) =>
      requestExploreQuestions(...(args as [])),
  };
});

const requestExploreColumnNarratives = vi.fn(() => Promise.resolve({ descriptions: {} }));
vi.mock("@/api/exploreColumnNarratives", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/exploreColumnNarratives")>();
  return {
    ...actual,
    requestExploreColumnNarratives: (...args: unknown[]) =>
      requestExploreColumnNarratives(...(args as [])),
  };
});

const putDatasetFamiliarity = vi.fn(() =>
  Promise.resolve({
    datasetId: "dataset_test_001",
    overallFamiliarity: "familiar",
    familiarityNote: null,
  } as never),
);
const getDatasetFamiliarity = vi.fn(() => Promise.resolve(null as never));
vi.mock("@/api/datasetFamiliarity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasetFamiliarity")>();
  return {
    ...actual,
    putDatasetFamiliarity: (...args: unknown[]) => putDatasetFamiliarity(...(args as [])),
    getDatasetFamiliarity: (...args: unknown[]) => getDatasetFamiliarity(...(args as [])),
  };
});

beforeEach(() => {
  resetStores();
  seedChurnReal();
  getDatasetProfile.mockClear();
  requestExploreQuestions.mockClear();
  requestExploreColumnNarratives.mockClear();
  putDatasetFamiliarity.mockClear();
  getDatasetFamiliarity.mockClear();
  getDatasetFamiliarity.mockResolvedValue(null as never);
});
afterEach(() => {
  resetStores();
});

describe("ExploreView — dataset familiarity gate", () => {
  it("blocks with the familiarity modal when reached directly, unanswered", async () => {
    renderWithProviders(<ExploreView />, {
      route: "/projects/project_test/explore?file=customer_churn.csv",
    });

    expect(
      await screen.findByRole("dialog", { name: /Your familiarity with this file/i }),
    ).toBeInTheDocument();
  });

  it("does not generate explore questions/narratives while the modal is blocking", async () => {
    renderWithProviders(<ExploreView />, {
      route: "/projects/project_test/explore?file=customer_churn.csv",
    });

    await screen.findByRole("dialog", { name: /Your familiarity with this file/i });
    expect(requestExploreQuestions).not.toHaveBeenCalled();
    expect(requestExploreColumnNarratives).not.toHaveBeenCalled();
  });

  it("does not show the modal once familiarity was already answered", async () => {
    getDatasetFamiliarity.mockResolvedValue({
      datasetId: "dataset_test_001",
      overallFamiliarity: "familiar",
    } as never);

    renderWithProviders(<ExploreView />, {
      route: "/projects/project_test/explore?file=customer_churn.csv",
    });

    await waitFor(() => expect(getDatasetFamiliarity).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(requestExploreQuestions).toHaveBeenCalled());
  });

  it("submitting the modal persists the answer and unblocks generation", async () => {
    renderWithProviders(<ExploreView />, {
      route: "/projects/project_test/explore?file=customer_churn.csv",
    });

    await screen.findByRole("dialog", { name: /Your familiarity with this file/i });
    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    await waitFor(() => expect(putDatasetFamiliarity).toHaveBeenCalled());
    const [datasetId, payload] = putDatasetFamiliarity.mock.calls.at(-1) as unknown as [
      string,
      { overallFamiliarity: string },
    ];
    expect(datasetId).toBe("dataset_test_001");
    expect(payload.overallFamiliarity).toBe("familiar");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  // This gate is a second, independent render site for FamiliarityStep — the note
  // has to reach the backend from here too, not just from Upload's modal.
  it("sends the optional note from this gate as well", async () => {
    renderWithProviders(<ExploreView />, {
      route: "/projects/project_test/explore?file=customer_churn.csv",
    });

    await screen.findByRole("dialog", { name: /Your familiarity with this file/i });
    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    fireEvent.change(screen.getByLabelText(/anything you.d like to add/i), {
      target: { value: "  arpu is new to me  " },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit/i }));

    await waitFor(() => expect(putDatasetFamiliarity).toHaveBeenCalled());
    const [, payload] = putDatasetFamiliarity.mock.calls.at(-1) as unknown as [
      string,
      { familiarityNote?: string },
    ];
    expect(payload.familiarityNote).toBe("arpu is new to me");
  });
});

// A location probe on the Domain route — asserts the forward transition target.
function DomainProbe() {
  const location = useLocation();
  return <div data-testid="domain-probe">{location.pathname}</div>;
}

describe("ExploreView — Continue to Domain", () => {
  beforeEach(() => {
    // Familiarity already answered, so the report (and its nav row) render without
    // the blocking modal in the way.
    getDatasetFamiliarity.mockResolvedValue({
      datasetId: "dataset_test_001",
      overallFamiliarity: "familiar",
    } as never);
  });

  it("advances to /domain when there is a real uploaded dataset", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={["/projects/project_test/upload/explore?file=customer_churn.csv"]}
        >
          <Routes>
            <Route path="/projects/:projectId/upload/explore" element={<ExploreView />} />
            <Route path="/projects/:projectId/domain" element={<DomainProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const continueBtn = await screen.findByRole("button", { name: /Continue to Domain/i });
    fireEvent.click(continueBtn);

    const probe = await screen.findByTestId("domain-probe");
    expect(probe.textContent).toContain("/projects/project_test/domain");
  });
});
