/**
 * Stage rendering — each of the five stages plus the Explore subview renders its
 * load-bearing landmarks from a seeded customer_churn fixture. Covers the Plan 02
 * acceptance "all five stages AND the Explore subview render".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";

import { DomainStage } from "@/features/domain/DomainStage";
import { ExploreView } from "@/features/explore/ExploreView";
import { PredictStage } from "@/features/predict/PredictStage";
import { RunStage } from "@/features/run/RunStage";
import { SetupStage } from "@/features/setup/SetupStage";
import { UploadStage } from "@/features/upload/UploadStage";
import { renderWithProviders, resetStores, seedChurn, seedChurnReal } from "@/test/renderWithProviders";

beforeEach(() => {
  resetStores();
  seedChurn();
  // The real-only Domain stage fetches an agent proposal on mount; keep it from
  // hitting the network in jsdom. Other stages don't call fetch on render.
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in test"))));
});
afterEach(() => {
  resetStores();
  vi.unstubAllGlobals();
});

describe("stage rendering", () => {
  it("Upload renders its eyebrow, title, and the empty-state dropzone", () => {
    // The redesigned upload holds its collection in component state (not the
    // workflow store), so a store fixture without a real datasetId leaves the
    // collection empty → the dropzone shows.
    renderWithProviders(<UploadStage />, { route: "/upload" });
    expect(screen.getByText("Stage 1 of 5")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Start with your data/i })).toBeInTheDocument();
    expect(screen.getByText(/Drop your file or folder here/i)).toBeInTheDocument();
  });

  it("Upload shows the 'already uploaded' card when a real dataset is in the store", () => {
    // A return visit: the store holds one real ParsedFile (datasetId) but the raw
    // Files are gone, so the read-only summary shows instead of the dropzone.
    seedChurnReal();
    renderWithProviders(<UploadStage />, { route: "/upload" });
    expect(screen.getByText(/I learned from/i)).toBeInTheDocument();
    expect(screen.getAllByText("customer_churn.csv").length).toBeGreaterThan(0);
  });

  it("Domain renders task options and the churned target (real dataset)", () => {
    // The real-only Domain stage requires an uploaded dataset (a real datasetId).
    seedChurnReal();
    renderWithProviders(<DomainStage />, { route: "/domain" });
    expect(screen.getByText("Stage 2 of 5")).toBeInTheDocument();
    // "Predict a category" appears both as the topline dropdown option and as the
    // rail's task value (which echoes the picked option for the intermediate tier).
    expect(screen.getAllByText("Predict a category").length).toBeGreaterThan(0);
    // The target column appears in the summary rail's "Target column" row.
    expect(screen.getAllByText("churned").length).toBeGreaterThan(0);
  });

  it("Domain shows an upload-required state when no real dataset is present", () => {
    // seedChurn (in beforeEach) seeds a fixture with no datasetId.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    expect(screen.getByText("Stage 2 of 5")).toBeInTheDocument();
    expect(screen.getByText(/Upload a dataset to continue/i)).toBeInTheDocument();
  });

  it("Setup renders the Experiment settings card", () => {
    // The real-only Setup stage needs an uploaded dataset to derive the plan.
    seedChurnReal();
    const { container } = renderWithProviders(<SetupStage />, { route: "/setup" });
    expect(screen.getByText("Experiment review")).toBeInTheDocument();
    // The supervised branch renders a single "Experiment settings" card (the three
    // editable rows: prepare data, choose models, choose how tested) in place of the
    // old numbered pipeline.
    expect(container.querySelectorAll(".setup-pipeline-card").length).toBe(1);
    expect(screen.getByText("Experiment settings")).toBeInTheDocument();
  });

  it("Run renders the training timeline (real SSE-driven run, no mock result)", () => {
    // Without a confirmed plan + live run, the stage shows the named-state timeline
    // rather than a mock best-model result (plan 09 replaced the fake AutoML timer).
    renderWithProviders(<RunStage />, { route: "/run" });
    expect(screen.getByText("Stage 4 of 5")).toBeInTheDocument();
    expect(screen.getByText("Training your model.")).toBeInTheDocument();
    // The named steps from the run-progress reducer are rendered.
    expect(screen.getByText("Training the candidate models")).toBeInTheDocument();
    expect(screen.getByText("Selecting the best model")).toBeInTheDocument();
  });

  it("Predict renders a sheet cell per non-target input column", () => {
    const { container } = renderWithProviders(<PredictStage />, { route: "/predict" });
    expect(screen.getByText("Stage 5 of 5")).toBeInTheDocument();
    // churned is the target → excluded; customer_id + 7 others remain (8 cells), plus
    // the sticky target cell the model fills in.
    expect(container.querySelectorAll(".predict-sheet-cell").length).toBe(8);
    expect(container.querySelectorAll("td.predict-sheet-y").length).toBe(1);
  });

  it("Explore renders the report (stat tiles) for a valid file", async () => {
    renderWithProviders(<ExploreView />, { route: "/upload/explore?file=customer_churn.csv" });
    // Data loads via a query (250ms mock latency) → wait for the heading.
    await waitFor(
      () => expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument(),
      { timeout: 3000 },
    );
    expect(screen.getByText(/Exploring/)).toBeInTheDocument();
  });
});
