/**
 * SetupStage real-only wiring (plan 08 + Setup redesign): the Experiment Planner's plan
 * renders in the review sidebar, and the single "Looks right — continue" button both
 * confirms the plan and advances to Run. A failed confirm must NOT navigate. The
 * experimentPlans API module and the stage-transition hook are mocked so we assert the
 * calls, not the network or the router.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import type { ExperimentPlan } from "@/api/types";
import { SetupStage } from "@/features/setup/SetupStage";
import { renderWithProviders, resetStores, seedChurnReal } from "@/test/renderWithProviders";
import { useUiStore } from "@/store/uiStore";
import { useWorkflowStore } from "@/store/workflowStore";

const plan: ExperimentPlan = {
  id: "expplan_test_v1",
  datasetId: "dataset_test_001",
  version: 1,
  taskType: "classification",
  targetColumn: "churned",
  excludedColumns: ["customer_id"],
  preprocessingSteps: ["standardize"],
  preprocessingRationale: {
    standardize: "Your 'monthly_spend' column dwarfs the others in scale.",
  },
  // At v1, the frozen recommendation matches the chosen steps/rationale.
  recommendedPreprocessingSteps: ["standardize"],
  recommendedPreprocessingRationale: {
    standardize: "Your 'monthly_spend' column dwarfs the others in scale.",
  },
  candidateModelIds: ["baseline", "interpretable_tree", "ensemble"],
  // At v1, the frozen model recommendation matches the chosen candidates.
  recommendedModelIds: ["baseline", "interpretable_tree", "ensemble"],
  presetModelIds: {
    recommended_starter: ["baseline", "interpretable_tree", "ensemble"],
    explainability_first: ["baseline", "interpretable_tree"],
    accuracy_oriented: ["baseline", "ensemble"],
  },
  presetDescriptions: {
    recommended_starter: "Checks whether learning happened without running too many models.",
    explainability_first: "Prioritises models that are easier to inspect and explain.",
    accuracy_oriented: "Tests stronger models that may perform better.",
  },
  activePreset: "recommended_starter",
  evaluationMethod: "cross_validation",
  cvFolds: 10,
  splitSeed: 42,
  splitTrainPercent: 66.0,
  splitPreserveOrder: false,
  // At v1, the frozen recommendation matches the chosen method.
  recommendedEvaluationMethod: "cross_validation",
  primaryMetric: "f1",
  recommendedPrimaryMetric: "f1",
  secondaryMetrics: ["accuracy"],
  rationale: "A tree is easy to read; the baseline keeps the result honest.",
  limitations: ["The dataset is small, so estimates are noisy."],
  requiresUserConfirmation: true,
  confirmed: false,
};

// Both the "Prepare the data" (row 1) and "Choose models to compare" (row 2) rows
// render a "pill good" badge by default (each selection == its recommendation) — row
// 1's text is literally "Recommended", row 2's names the active preset (e.g.
// "Recommended starter"), so plain findByText("Recommended") is ambiguous either way.
// These scope a pill lookup to a specific row by its title, matching on class rather
// than exact text.
function stepCard(title: RegExp): HTMLElement {
  // The row is itself the clickable button, titled with the row name.
  return screen.getByRole("button", { name: title });
}
function pillIn(card: HTMLElement): HTMLElement | null {
  return card.querySelector(".pill.good");
}

const requestExperimentPlan = vi.fn(() => Promise.resolve(plan));
const confirmExperimentPlan = vi.fn(() =>
  Promise.resolve({ ...plan, confirmed: true }),
);
// Default: no existing confirmed plan for the dataset → Setup proposes a fresh one.
const getLatestExperimentPlan = vi.fn<() => Promise<ExperimentPlan | null>>(() =>
  Promise.resolve(null),
);
// Preprocessing editor: options come from WEKA-backed backend; save persists a new
// unconfirmed version echoing the edited steps.
const PREPROCESSING_OPTIONS = [
  { id: "impute_missing", label: "Fill in missing values", description: "Fill gaps.", available: true },
  { id: "normalize", label: "Normalize numbers (0–1)", description: "Scale 0..1.", available: true },
  { id: "standardize", label: "Standardize numbers", description: "Zero mean.", available: true },
  { id: "discretize_numeric", label: "Turn numbers into categories", description: "Binning.", available: false },
];
const getPreprocessingOptions = vi.fn(() => Promise.resolve(PREPROCESSING_OPTIONS));
const updatePreprocessingSteps = vi.fn((_id: string, steps: string[]) =>
  Promise.resolve({ ...plan, id: "expplan_test_v2", version: 2, preprocessingSteps: steps, confirmed: false }),
);
// Model editor: options come from the approved registry (per task type); save persists a
// new unconfirmed version echoing the edited candidate models. baseline is always kept.
const MODEL_OPTIONS = [
  { id: "baseline", label: "Baseline (most-frequent)", description: "A floor.", available: true, isBaseline: true, family: "rules" },
  { id: "interpretable_tree", label: "Decision tree", description: "Readable.", available: true, isBaseline: false, family: "tree" },
  { id: "linear_model", label: "Linear model", description: "Simple.", available: true, isBaseline: false, family: "linear" },
  { id: "ensemble", label: "Random forest", description: "Accurate.", available: true, isBaseline: false, family: "ensemble" },
];
const getModelOptions = vi.fn((_taskType: string) => Promise.resolve(MODEL_OPTIONS));
const updateModelIds = vi.fn((_id: string, ids: string[]) =>
  Promise.resolve({ ...plan, id: "expplan_test_v2", version: 2, candidateModelIds: ids, confirmed: false }),
);
// Evaluation editor: no live-catalog fetch (the method list is static); save persists a
// new unconfirmed version echoing the edited method + params.
const updateEvaluation = vi.fn(
  (
    _id: string,
    update: {
      evaluationMethod: string;
      cvFolds: number;
      splitSeed: number;
      splitTrainPercent: number;
      splitPreserveOrder: boolean;
    },
  ) =>
    Promise.resolve({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      evaluationMethod: update.evaluationMethod,
      cvFolds: update.cvFolds,
      splitSeed: update.splitSeed,
      splitTrainPercent: update.splitTrainPercent,
      splitPreserveOrder: update.splitPreserveOrder,
      confirmed: false,
    }),
);

// Metric editor: options come from the approved metric table (per task type); save
// persists a new unconfirmed version echoing the edited primary + secondary metrics.
const METRIC_OPTIONS = [
  { id: "accuracy", label: "Accuracy", description: "Share correct.", isPrimaryRecommended: false },
  { id: "f1", label: "Weighted F1", description: "Balanced.", isPrimaryRecommended: true },
  { id: "kappa", label: "Cohen's kappa", description: "Chance-corrected.", isPrimaryRecommended: false },
];
const getMetricOptions = vi.fn((_taskType: string) => Promise.resolve(METRIC_OPTIONS));
const updateMetrics = vi.fn(
  (_id: string, update: { primaryMetric: string; secondaryMetrics: string[] }) =>
    Promise.resolve({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      primaryMetric: update.primaryMetric,
      secondaryMetrics: update.secondaryMetrics,
      confirmed: false,
    }),
);

vi.mock("@/api/experimentPlans", () => ({
  requestExperimentPlan: (...args: unknown[]) => requestExperimentPlan(...(args as [])),
  confirmExperimentPlan: (...args: unknown[]) => confirmExperimentPlan(...(args as [])),
  getLatestExperimentPlan: (...args: unknown[]) => getLatestExperimentPlan(...(args as [])),
  getPreprocessingOptions: (...args: unknown[]) => getPreprocessingOptions(...(args as [])),
  updatePreprocessingSteps: (...args: unknown[]) =>
    updatePreprocessingSteps(...(args as [string, string[]])),
  getModelOptions: (...args: unknown[]) => getModelOptions(...(args as [string])),
  updateModelIds: (...args: unknown[]) => updateModelIds(...(args as [string, string[]])),
  updateEvaluation: (...args: unknown[]) =>
    updateEvaluation(...(args as [string, Parameters<typeof updateEvaluation>[1]])),
  getMetricOptions: (...args: unknown[]) => getMetricOptions(...(args as [string])),
  updateMetrics: (...args: unknown[]) =>
    updateMetrics(...(args as [string, Parameters<typeof updateMetrics>[1]])),
}));

// Mock navigation: the "Continue" button routes through useStageTransition; we assert
// the target stage rather than driving the real router.
const goToStage = vi.fn();
vi.mock("@/features/workflow/useStageTransition", () => ({
  useStageTransition: () => goToStage,
}));

// The preprocessing editor's follow-up pill row is gated on the user's self-reported ML
// expertise. Only useMe is stubbed (the route guards keep their real
// implementations); `mlExpertise` is a let so a test can move the tier.
let mlExpertise = "beginner";
vi.mock("@/app/RequireAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/RequireAuth")>()),
  useMe: () => ({ data: { mlExpertise } }),
}));

beforeEach(() => {
  resetStores();
  seedChurnReal();
  requestExperimentPlan.mockClear();
  confirmExperimentPlan.mockClear();
  confirmExperimentPlan.mockResolvedValue({ ...plan, confirmed: true });
  getLatestExperimentPlan.mockClear();
  getLatestExperimentPlan.mockResolvedValue(null);
  getPreprocessingOptions.mockClear();
  getPreprocessingOptions.mockResolvedValue(PREPROCESSING_OPTIONS);
  updatePreprocessingSteps.mockClear();
  updatePreprocessingSteps.mockImplementation((_id: string, steps: string[]) =>
    Promise.resolve({ ...plan, id: "expplan_test_v2", version: 2, preprocessingSteps: steps, confirmed: false }),
  );
  getModelOptions.mockClear();
  getModelOptions.mockResolvedValue(MODEL_OPTIONS);
  updateModelIds.mockClear();
  updateModelIds.mockImplementation((_id: string, ids: string[]) =>
    Promise.resolve({ ...plan, id: "expplan_test_v2", version: 2, candidateModelIds: ids, confirmed: false }),
  );
  updateEvaluation.mockClear();
  updateEvaluation.mockImplementation((_id: string, update) =>
    Promise.resolve({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      evaluationMethod: update.evaluationMethod,
      cvFolds: update.cvFolds,
      splitSeed: update.splitSeed,
      splitTrainPercent: update.splitTrainPercent,
      splitPreserveOrder: update.splitPreserveOrder,
      confirmed: false,
    }),
  );
  getMetricOptions.mockClear();
  getMetricOptions.mockResolvedValue(METRIC_OPTIONS);
  updateMetrics.mockClear();
  updateMetrics.mockImplementation((_id: string, update) =>
    Promise.resolve({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      primaryMetric: update.primaryMetric,
      secondaryMetrics: update.secondaryMetrics,
      confirmed: false,
    }),
  );
  goToStage.mockClear();
  mlExpertise = "beginner";
});
afterEach(() => {
  resetStores();
});

describe("SetupStage (real-only)", () => {
  // Regression: Setup derived its inputs from the schema alone and never read
  // excludedCols, so a column excluded on Domain was still counted (and drawn) here.
  it("leaves a column excluded on Domain out of the input count", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalledTimes(1));

    const pill = await screen.findByText(/\d+ inputs → predict churned/);
    const before = Number(pill.textContent!.match(/(\d+) inputs/)![1]);

    // Exclude one real, non-target column — the same composite key Domain writes.
    useWorkflowStore.setState({ excludedCols: ["f1:customer_id"] });

    await waitFor(() => {
      expect(screen.getByText(`${before - 1} inputs → predict churned`)).toBeInTheDocument();
    });
  });

  it("renders the proposed plan: headline and checklist", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalledTimes(1));

    expect(await screen.findByText(/Proposed experiment plan/)).toBeInTheDocument();
    // Sidebar headline names the target (the churn fixture's target is "churned").
    expect(screen.getByText(/Predict/)).toBeInTheDocument();
    // Experiment settings rows show the current setting for each decision.
    expect(
      within(stepCard(/Choose models to compare/i)).getByText("3 model families"),
    ).toBeInTheDocument();
    expect(
      within(stepCard(/Choose how results are tested/i)).getByText("Cross-validation"),
    ).toBeInTheDocument();
    expect(
      within(stepCard(/Prepare the data/i)).getByText("Rescale numbers to a comparable range"),
    ).toBeInTheDocument();
    // The plan summary rail mirrors the same settings as scannable rows.
    expect(screen.getAllByText("3 model families").length).toBeGreaterThan(1);
    expect(screen.getAllByText("Cross-validation").length).toBeGreaterThan(1);
    expect(screen.getAllByText("Rescale numbers to a comparable range").length).toBeGreaterThan(1);
    // The old two-step Confirm button is gone (merged into Continue).
    expect(screen.queryByRole("button", { name: /Confirm plan/i })).toBeNull();
  });

  it("Continue confirms the plan then navigates to Run", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    const continueBtn = await screen.findByRole("button", { name: /^Continue/i });
    // Enabled once the plan has landed (only disabled while loading).
    await waitFor(() => expect(continueBtn).not.toBeDisabled());

    fireEvent.click(continueBtn);

    await waitFor(() => expect(confirmExperimentPlan).toHaveBeenCalledWith("expplan_test_v1"));
    await waitFor(() => expect(goToStage).toHaveBeenCalledWith(4));
  });

  it("does not navigate when the confirm fails", async () => {
    confirmExperimentPlan.mockRejectedValueOnce(new Error("boom"));
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    const continueBtn = await screen.findByRole("button", { name: /^Continue/i });
    await waitFor(() => expect(continueBtn).not.toBeDisabled());

    fireEvent.click(continueBtn);

    await waitFor(() => expect(confirmExperimentPlan).toHaveBeenCalled());
    expect(goToStage).not.toHaveBeenCalled();
    expect(await screen.findByText(/Couldn't confirm the plan/)).toBeInTheDocument();
    // Button re-enabled so the user can retry.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Continue/i })).not.toBeDisabled(),
    );
  });

  it("adopts an already-confirmed plan and skips the confirm POST on Continue", async () => {
    getLatestExperimentPlan.mockResolvedValue({ ...plan, confirmed: true });
    renderWithProviders(<SetupStage />, { route: "/setup" });

    // The adopted (already-confirmed) plan renders; no fresh plan is proposed.
    expect(await screen.findAllByText("3 model families")).not.toHaveLength(0);
    expect(requestExperimentPlan).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole("button", { name: /^Continue/i }));

    await waitFor(() => expect(goToStage).toHaveBeenCalledWith(4));
    expect(confirmExperimentPlan).not.toHaveBeenCalled();
  });

  it("adopts an existing UNCONFIRMED plan on mount and does not re-propose", async () => {
    // The refresh regression: an unconfirmed edit persisted last visit must be adopted,
    // NOT discarded and replaced by a fresh LLM proposal (which lost the edit before).
    getLatestExperimentPlan.mockResolvedValue({
      ...plan,
      id: "expplan_test_v2",
      preprocessingSteps: ["normalize"],
      confirmed: false,
    });
    renderWithProviders(<SetupStage />, { route: "/setup" });

    // The persisted plan renders and no fresh proposal is made.
    expect(await screen.findByText(/Proposed experiment plan/)).toBeInTheDocument();
    await waitFor(() => expect(getLatestExperimentPlan).toHaveBeenCalled());
    expect(requestExperimentPlan).not.toHaveBeenCalled();
    // Setup fetches the newest version (preferLatest), not the confirmed-preferred default.
    expect(getLatestExperimentPlan).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ preferLatest: true }),
    );
  });

  it("proposes a fresh plan only when no plan exists yet", async () => {
    // First-ever visit: /latest 404s → null → propose v1.
    getLatestExperimentPlan.mockResolvedValue(null);
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalledTimes(1));
  });
});

describe("SetupStage — preprocessing editor", () => {
  const openModal = async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    // The step-3 pipeline card is a button; its title is "Preprocessing".
    fireEvent.click(await screen.findByRole("button", { name: /Prepare the data/i }));
    return screen.findByText(/Edit preprocessing/);
  };

  it("opens the modal and lists WEKA-backed options with the current selection", async () => {
    await openModal();
    await waitFor(() => expect(getPreprocessingOptions).toHaveBeenCalled());

    // The five-ish options render; the current step ("standardize") is pre-checked.
    const standardize = await screen.findByRole("checkbox", { name: /Standardize numbers/i });
    expect(standardize).toBeChecked();
    const normalize = screen.getByRole("checkbox", { name: /Normalize numbers/i });
    expect(normalize).not.toBeChecked();
    // An option WEKA reports missing is disabled.
    expect(screen.getByRole("checkbox", { name: /Turn numbers into categories/i })).toBeDisabled();
  });

  it("saves the edited steps as a new version and closes", async () => {
    await openModal();
    // Toggle: uncheck standardize, check normalize.
    fireEvent.click(await screen.findByRole("checkbox", { name: /Standardize numbers/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Normalize numbers/i }));

    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() =>
      expect(updatePreprocessingSteps).toHaveBeenCalledWith("expplan_test_v1", ["normalize"]),
    );
    // Modal closes on success.
    await waitFor(() => expect(screen.queryByText(/Edit preprocessing/)).toBeNull());
  });

  it("editing a plan returns it to an unconfirmed (re-confirm) state", async () => {
    // Adopt an already-confirmed plan, then edit preprocessing — the sidebar must go
    // back to a Confirm/Continue (unconfirmed) posture because the experiment changed.
    getLatestExperimentPlan.mockResolvedValue({ ...plan, confirmed: true });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await screen.findAllByText("3 model families");

    fireEvent.click(await screen.findByRole("button", { name: /Prepare the data/i }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Normalize numbers/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() => expect(updatePreprocessingSteps).toHaveBeenCalled());
    // After the (unconfirmed) save, Continue must confirm again before navigating.
    fireEvent.click(await screen.findByRole("button", { name: /^Continue/i }));
    await waitFor(() => expect(confirmExperimentPlan).toHaveBeenCalledWith("expplan_test_v2"));
  });

  it("shows an error with retry when the options fetch fails", async () => {
    getPreprocessingOptions.mockRejectedValueOnce(new Error("weka down"));
    await openModal();

    expect(await screen.findByText(/weka down/)).toBeInTheDocument();
    // Retry re-requests and then renders the options.
    getPreprocessingOptions.mockResolvedValueOnce(PREPROCESSING_OPTIONS);
    fireEvent.click(screen.getByRole("button", { name: /Try again/i }));
    expect(await screen.findByRole("checkbox", { name: /Standardize numbers/i })).toBeInTheDocument();
  });

  it("does not close and shows an error when the save fails", async () => {
    updatePreprocessingSteps.mockRejectedValueOnce(new Error("save boom"));
    await openModal();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Normalize numbers/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    expect(await screen.findByText(/Couldn't save your changes/)).toBeInTheDocument();
    // Modal stays open.
    expect(screen.getByText(/Edit preprocessing/)).toBeInTheDocument();
  });
});

describe('SetupStage — preprocessing "Ask a follow-up in chat" row', () => {
  const openModal = async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /Prepare the data/i }));
    return screen.findByText(/Edit preprocessing/);
  };

  it("shows one short pill per option on offer", async () => {
    await openModal();

    expect(await screen.findByText("Ask a follow-up in chat")).toBeInTheDocument();
    // The pill echoes the checkbox label right above it, so the two can't drift. Every
    // option gets one — including the unavailable "Turn numbers into categories", whose
    // checkbox is visible (disabled) and so still deserves an explanation.
    expect(screen.getByText("What is Fill in missing values?")).toBeInTheDocument();
    expect(screen.getByText("What is Normalize numbers (0–1)?")).toBeInTheDocument();
    expect(screen.getByText("What is Standardize numbers?")).toBeInTheDocument();
    expect(screen.getByText("What is Turn numbers into categories?")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(PREPROCESSING_OPTIONS.length);
  });

  it("keys the pills to the options WEKA offers, not the ticked selection", async () => {
    // Only "standardize" is checked in the plan, but the row still explains every option
    // shown — so the pills don't churn as the user ticks boxes.
    await openModal();
    await screen.findByText("What is Fill in missing values?");

    fireEvent.click(await screen.findByRole("checkbox", { name: /Standardize numbers/i }));

    expect(screen.getByText("What is Standardize numbers?")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(PREPROCESSING_OPTIONS.length);
  });

  it("seeds the composer with the full templated question, not the short pill text", async () => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    await openModal();
    await screen.findByText("What is Fill in missing values?");

    fireEvent.click(
      screen.getByRole("listitem", { name: "Ask in chat: What is Fill in missing values?" }),
    );

    // The pill stays short; the composer gets the step's effect, the ask, and the user's
    // own file — so the assistant answers about this dataset, not the concept in general.
    expect(useUiStore.getState().composerDraft).toBe(
      "Fill in missing values will replace blank cells with an estimated value. " +
        "Can you explain in detail what this is in the context of customer_churn.csv?",
    );
    expect(useUiStore.getState().composerWiggleNonce).toBe(1);
  });

  it("falls back to naming 'the dataset' when the file name is unknown", async () => {
    // A mock/fixture file carries no datasetId, so realFile — and with it the name — is
    // undefined. The sentence must still land, never "in the context of undefined".
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    useWorkflowStore.setState({
      files: useWorkflowStore.getState().files.map((f) => ({ ...f, name: "" })),
    });
    await openModal();
    await screen.findByText("What is Fill in missing values?");

    fireEvent.click(
      screen.getByRole("listitem", { name: "Ask in chat: What is Fill in missing values?" }),
    );

    expect(useUiStore.getState().composerDraft).toBe(
      "Fill in missing values will replace blank cells with an estimated value. " +
        "Can you explain in detail what this is in the context of the dataset?",
    );
  });

  it("keeps the modal open when a pill is clicked, preserving unsaved ticks", async () => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    await openModal();

    // Make an unsaved edit first: the dock path must not discard it.
    const normalize = await screen.findByRole("checkbox", { name: /Normalize numbers/i });
    fireEvent.click(normalize);
    expect(normalize).toBeChecked();

    fireEvent.click(
      screen.getByRole("listitem", { name: "Ask in chat: What is Fill in missing values?" }),
    );

    // Regression guard for the dock wiring: without ExploreModal's dock context the pill
    // would fall back to onClose, closing the modal and losing the tick above.
    expect(screen.getByText(/Edit preprocessing/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Normalize numbers/i })).toBeChecked();
    expect(updatePreprocessingSteps).not.toHaveBeenCalled();
  });

  it("is hidden for an advanced user, who doesn't need the primer", async () => {
    mlExpertise = "advanced";
    await openModal();
    // Wait for the options themselves so this isn't a vacuous pass on an unsettled fetch.
    await screen.findByRole("checkbox", { name: /Standardize numbers/i });

    expect(screen.queryByText("Ask a follow-up in chat")).not.toBeInTheDocument();
    expect(screen.queryByText("What is Fill in missing values?")).not.toBeInTheDocument();
  });

  it("shows for an intermediate user", async () => {
    mlExpertise = "intermediate";
    await openModal();
    expect(await screen.findByText("Ask a follow-up in chat")).toBeInTheDocument();
  });

  it("renders no row when WEKA offers no options", async () => {
    getPreprocessingOptions.mockResolvedValueOnce([]);
    await openModal();
    await screen.findByText(/No preprocessing options are available/);

    expect(screen.queryByText("Ask a follow-up in chat")).not.toBeInTheDocument();
  });
});

describe("SetupStage — evaluation editor", () => {
  const openModal = async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    // The step-5 pipeline card is a button; its title is "Evaluation".
    fireEvent.click(await screen.findByRole("button", { name: /Choose how results are tested/i }));
    return screen.findByText(/Edit evaluation/);
  };

  it("opens the modal with the current method + params pre-filled", async () => {
    await openModal();

    expect(screen.getByRole("radio", { name: /Cross-validation/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /A held-out split/i })).not.toBeChecked();
    expect(screen.getByLabelText(/Number of folds/i)).toHaveValue(10);
    expect(screen.getByLabelText(/Random seed/i)).toHaveValue(42);
  });

  // Regression: one shared params block rendered AFTER both radios, so cross-validation's
  // fields sat below the held-out-split radio and read as belonging to it. (Held-out split
  // looked fine only because it is the last radio.) Each method's params must now sit
  // between its own radio and the next one.
  it("renders each method's params directly under that method's radio", async () => {
    await openModal();
    const splitRadio = screen.getByRole("radio", { name: /A held-out split/i });

    // Cross-validation is selected: its folds field precedes the held-out-split radio.
    const folds = screen.getByLabelText(/Number of folds/i);
    expect(folds.compareDocumentPosition(splitRadio) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();

    // Held-out split selected: its params follow its own radio (and CV's are unmounted).
    fireEvent.click(splitRadio);
    const trainPercent = screen.getByLabelText(/Train percentage/i);
    expect(splitRadio.compareDocumentPosition(trainPercent) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(screen.queryByLabelText(/Number of folds/i)).toBeNull();
  });

  it("switching method swaps the visible parameter fields", async () => {
    await openModal();

    fireEvent.click(screen.getByRole("radio", { name: /A held-out split/i }));
    expect(screen.queryByLabelText(/Number of folds/i)).toBeNull();
    expect(screen.getByLabelText(/Train percentage/i)).toHaveValue(66);
    expect(screen.getByLabelText(/Preserve row order/i)).not.toBeChecked();
  });

  it("saves the edited method + params as a new version and closes", async () => {
    await openModal();
    fireEvent.click(screen.getByRole("radio", { name: /A held-out split/i }));
    fireEvent.change(screen.getByLabelText(/Train percentage/i), { target: { value: "80" } });
    fireEvent.click(screen.getByLabelText(/Preserve row order/i));

    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() =>
      expect(updateEvaluation).toHaveBeenCalledWith("expplan_test_v1", {
        evaluationMethod: "percentage_split",
        cvFolds: 10,
        splitSeed: 42,
        splitTrainPercent: 80,
        splitPreserveOrder: true,
      }),
    );
    // Modal closes on success.
    await waitFor(() => expect(screen.queryByText(/Edit evaluation/)).toBeNull());
  });

  it("editing a plan returns it to an unconfirmed (re-confirm) state", async () => {
    getLatestExperimentPlan.mockResolvedValue({ ...plan, confirmed: true });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await screen.findAllByText("3 model families");

    fireEvent.click(await screen.findByRole("button", { name: /Choose how results are tested/i }));
    fireEvent.change(await screen.findByLabelText(/Number of folds/i), {
      target: { value: "5" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() => expect(updateEvaluation).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /^Continue/i }));
    await waitFor(() => expect(confirmExperimentPlan).toHaveBeenCalledWith("expplan_test_v2"));
  });

  it("blocks Save when folds is invalid", async () => {
    await openModal();
    fireEvent.change(screen.getByLabelText(/Number of folds/i), { target: { value: "1" } });

    expect(screen.getByRole("button", { name: /Save changes/i })).toBeDisabled();
    expect(updateEvaluation).not.toHaveBeenCalled();
  });

  it("blocks Save when train percent is out of range", async () => {
    await openModal();
    fireEvent.click(screen.getByRole("radio", { name: /A held-out split/i }));
    fireEvent.change(screen.getByLabelText(/Train percentage/i), { target: { value: "0" } });

    expect(screen.getByRole("button", { name: /Save changes/i })).toBeDisabled();
    expect(updateEvaluation).not.toHaveBeenCalled();
  });

  it("does not close and shows an error when the save fails", async () => {
    updateEvaluation.mockRejectedValueOnce(new Error("save boom"));
    await openModal();
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    expect(await screen.findByText(/Couldn't save your changes/)).toBeInTheDocument();
    expect(screen.getByText(/Edit evaluation/)).toBeInTheDocument();
  });
});

describe("SetupStage — recommended evaluation pill (step-5 card)", () => {
  it("shows a Recommended pill on the step-5 card when the method matches the recommendation", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    await screen.findByRole("button", { name: /Choose how results are tested/i });
    const card = stepCard(/Choose how results are tested/i);
    expect(pillIn(card)).not.toBeNull();
  });

  it("hides the pill once the method diverges from the recommendation", async () => {
    getLatestExperimentPlan.mockResolvedValue({
      ...plan,
      evaluationMethod: "percentage_split",
      recommendedEvaluationMethod: "cross_validation",
    });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await screen.findAllByText("3 model families");

    const card = stepCard(/Choose how results are tested/i);
    expect(pillIn(card)).toBeNull();
  });
});

describe("SetupStage — recommended preprocessing pill", () => {
  it("shows a Recommended pill on the Prepare-the-data row", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    // The row carries a Recommended pill (the plan has a preprocessing step).
    // Scope to the Prepare-the-data row — the Model row also shows a "Recommended" pill.
    await screen.findByRole("button", { name: /Prepare the data/i });
    expect(pillIn(stepCard(/Prepare the data/i))).toBeInTheDocument();
  });

  it("renders no pill when there is no recommendation", async () => {
    // The pill keys off the RECOMMENDED fields, so clear those (not the current steps).
    requestExperimentPlan.mockResolvedValueOnce({
      ...plan,
      preprocessingSteps: [],
      preprocessingRationale: {},
      recommendedPreprocessingSteps: [],
      recommendedPreprocessingRationale: {},
    });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    // Wait for the plan to land.
    await screen.findByRole("button", { name: /Prepare the data/i });
    // The preprocessing row has no pill (its recommendation was cleared). The model
    // row still shows its own pill, so scope this assertion to the preprocessing row.
    const prepCard = stepCard(/Prepare the data/i);
    expect(pillIn(prepCard)).toBeNull();
  });

  it("hides the row pill once the selection diverges from the recommendation", async () => {
    // The bug fix: the row pill must not appear to label an EDITED (non-recommended)
    // selection as recommended. After the user edits to steps that differ from the original
    // recommendation, the row's "Recommended" pill disappears — the current-setting value
    // then reflects the new selection. (The pill/why still live per-option in the modal,
    // pinned to the original there.)
    updatePreprocessingSteps.mockResolvedValueOnce({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      preprocessingSteps: ["normalize"], // differs from recommended ["standardize"]
      preprocessingRationale: {},
      confirmed: false,
      // recommended* intentionally carried over from ...plan (the original standardize).
    });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    // Before the edit the preprocessing row shows the pill (selection == recommendation).
    await screen.findByRole("button", { name: /Prepare the data/i });
    expect(pillIn(stepCard(/Prepare the data/i))).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /Prepare the data/i }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Standardize numbers/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Normalize numbers/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));
    await waitFor(() => expect(updatePreprocessingSteps).toHaveBeenCalled());

    // ...and the modal has closed, so no pill remains on the PREPARE-THE-DATA row (the
    // model row's own pill is unaffected, hence the scoped lookup).
    await waitFor(() => expect(screen.queryByText(/Edit preprocessing/)).toBeNull());
    expect(pillIn(stepCard(/Prepare the data/i))).toBeNull();
  });

  it("keeps the pill when an edit re-selects exactly the recommended steps", async () => {
    // Re-selecting the recommendation (order-independent) keeps the pill — the fix keys on
    // set-equality of current vs recommended, not on "was it ever edited".
    updatePreprocessingSteps.mockResolvedValueOnce({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      preprocessingSteps: ["standardize"], // same as recommended
      confirmed: false,
    });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    fireEvent.click(await screen.findByRole("button", { name: /Prepare the data/i }));
    // Toggle standardize off then on (net: still selected) and save.
    fireEvent.click(await screen.findByRole("checkbox", { name: /Standardize numbers/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Standardize numbers/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));
    await waitFor(() => expect(updatePreprocessingSteps).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/Edit preprocessing/)).toBeNull());

    // Selection still equals the recommendation → the preprocessing row pill remains.
    expect(pillIn(stepCard(/Prepare the data/i))).toBeInTheDocument();
  });

  it("in the modal, shows the pill + why only next to recommended options", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /Prepare the data/i }));
    await screen.findByText(/Edit preprocessing/);

    // Two "Recommended" pills now exist — the step-3 card (behind the modal) and the
    // standardize option inside the modal.
    const pills = await screen.findAllByText("Recommended");
    expect(pills.length).toBeGreaterThanOrEqual(2);
    // The recommended option (standardize) shows its dynamic why.
    expect(
      screen.getByText(/Why: Your 'monthly_spend' column dwarfs the others in scale/),
    ).toBeInTheDocument();
    // A non-recommended option (normalize) shows its description but no "Why:" line.
    expect(screen.queryByText(/Why: Your numeric columns are on very different scales/)).toBeNull();
  });
});

describe("SetupStage — model editor", () => {
  const openModelModal = async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    // The step-4 pipeline card is a button titled "Model comparison".
    fireEvent.click(await screen.findByRole("button", { name: /Choose models to compare/i }));
    return screen.findByText(/Edit model comparison/);
  };

  const openCustomMode = async () => {
    await openModelModal();
    await waitFor(() => expect(getModelOptions).toHaveBeenCalledWith("classification", "expplan_test_v1"));
    fireEvent.click(await screen.findByRole("radio", { name: /Custom model selection/i }));
  };

  it("opens the modal and lists the three preset cards with the recommended starter selected", async () => {
    await openModelModal();
    await waitFor(() => expect(getModelOptions).toHaveBeenCalledWith("classification", "expplan_test_v1"));

    expect(await screen.findByRole("radio", { name: /Recommended starter/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Explainability-first/i })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /Accuracy-oriented/i })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /Custom model selection/i })).not.toBeChecked();
  });

  it("switching to Custom mode lists the registry options and locks baseline on", async () => {
    await openCustomMode();

    // The current candidates (baseline, decision tree, ensemble) are pre-checked.
    const tree = await screen.findByRole("checkbox", { name: /Decision tree/i });
    expect(tree).toBeChecked();
    const linear = screen.getByRole("checkbox", { name: /Linear model/i });
    expect(linear).not.toBeChecked();
    // Baseline is checked AND disabled (always included, can't be removed).
    const baseline = screen.getByRole("checkbox", { name: /Baseline \(most-frequent\)/i });
    expect(baseline).toBeChecked();
    expect(baseline).toBeDisabled();
  });

  it("selecting a different preset card saves that preset's exact model set", async () => {
    await openModelModal();
    await waitFor(() => expect(getModelOptions).toHaveBeenCalledWith("classification", "expplan_test_v1"));

    fireEvent.click(await screen.findByRole("radio", { name: /Explainability-first/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() =>
      expect(updateModelIds).toHaveBeenCalledWith("expplan_test_v1", [
        "baseline",
        "interpretable_tree",
      ]),
    );
    await waitFor(() => expect(screen.queryByText(/Edit model comparison/)).toBeNull());
  });

  it("saves a custom-edited model set as a new version and closes", async () => {
    await openCustomMode();
    // Add linear_model, remove ensemble.
    fireEvent.click(await screen.findByRole("checkbox", { name: /Linear model/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Random forest/i }));

    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() =>
      expect(updateModelIds).toHaveBeenCalledWith("expplan_test_v1", [
        "baseline",
        "interpretable_tree",
        "linear_model",
      ]),
    );
    await waitFor(() => expect(screen.queryByText(/Edit model comparison/)).toBeNull());
  });

  it("editing the models returns the plan to an unconfirmed (re-confirm) state", async () => {
    getLatestExperimentPlan.mockResolvedValue({ ...plan, confirmed: true });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await screen.findAllByText("3 model families");

    fireEvent.click(await screen.findByRole("button", { name: /Choose models to compare/i }));
    await waitFor(() => expect(getModelOptions).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("radio", { name: /Custom model selection/i }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Linear model/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() => expect(updateModelIds).toHaveBeenCalled());
    // After the (unconfirmed) save, Continue must confirm again before navigating.
    fireEvent.click(await screen.findByRole("button", { name: /^Continue/i }));
    await waitFor(() => expect(confirmExperimentPlan).toHaveBeenCalledWith("expplan_test_v2"));
  });

  it("shows an error with retry when the model options fetch fails", async () => {
    getModelOptions.mockRejectedValueOnce(new Error("registry down"));
    await openModelModal();

    expect(await screen.findByText(/registry down/)).toBeInTheDocument();
    getModelOptions.mockResolvedValueOnce(MODEL_OPTIONS);
    fireEvent.click(screen.getByRole("button", { name: /Try again/i }));
    expect(await screen.findByRole("radio", { name: /Recommended starter/i })).toBeInTheDocument();
  });

  it("does not close and shows an error when the save fails", async () => {
    updateModelIds.mockRejectedValueOnce(new Error("save boom"));
    await openCustomMode();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Linear model/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    expect(await screen.findByText(/Couldn't save your changes/)).toBeInTheDocument();
    expect(screen.getByText(/Edit model comparison/)).toBeInTheDocument();
  });

  it("filters the custom browser by search text", async () => {
    await openCustomMode();
    const search = await screen.findByPlaceholderText(/Search models/i);
    fireEvent.change(search, { target: { value: "linear" } });

    expect(screen.getByRole("checkbox", { name: /Linear model/i })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Decision tree/i })).toBeNull();
  });

  it("filters the custom browser by family chip", async () => {
    await openCustomMode();
    fireEvent.click(await screen.findByRole("button", { name: /^Tree$/i }));

    expect(screen.getByRole("checkbox", { name: /Decision tree/i })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Linear model/i })).toBeNull();
  });

  it("removes a model from the custom set via the sidebar remove button", async () => {
    await openCustomMode();
    fireEvent.click(await screen.findByRole("button", { name: /Remove Decision tree/i }));

    expect(screen.getByRole("checkbox", { name: /Decision tree/i })).not.toBeChecked();
  });
});

describe("SetupStage — recommended model pill (step-4 row)", () => {
  it("shows a Recommended starter pill on the Choose-models-to-compare row", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    // Scope to the Choose-models-to-compare row (the Prepare-the-data row also has a pill).
    await screen.findByRole("button", { name: /Choose models to compare/i });
    expect(pillIn(stepCard(/Choose models to compare/i))).toBeInTheDocument();
    expect(
      within(stepCard(/Choose models to compare/i)).getByText("Recommended starter"),
    ).toBeInTheDocument();
  });

  it("hides the step-4 pill + why once the model selection diverges from every preset", async () => {
    // Edit to a model set that matches none of the three presets → the card pill/why go away.
    updateModelIds.mockResolvedValueOnce({
      ...plan,
      id: "expplan_test_v2",
      version: 2,
      candidateModelIds: ["baseline", "linear_model"], // differs from every preset
      activePreset: null,
      confirmed: false,
    });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());

    await screen.findByRole("button", { name: /Choose models to compare/i });
    expect(pillIn(stepCard(/Choose models to compare/i))).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Choose models to compare/i }));
    await waitFor(() => expect(getModelOptions).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("radio", { name: /Custom model selection/i }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Linear model/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Decision tree/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Random forest/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));
    await waitFor(() => expect(updateModelIds).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(/Edit model comparison/)).toBeNull());

    // The model card no longer shows a pill (selection matches no preset). The
    // preprocessing card's own pill is unaffected.
    expect(pillIn(stepCard(/Choose models to compare/i))).toBeNull();
  });
});

describe("SetupStage — ask-the-assistant seeded message", () => {
  const draft = () => useUiStore.getState().composerDraft;

  beforeEach(() => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
  });

  it("spells out the framing and the plan, naming the models", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    const ask = await screen.findByRole("button", { name: "Ask about this experiment plan" });

    fireEvent.click(ask);

    expect(draft()).toContain("The current experiment plan will use the columns: ");
    expect(draft()).toContain("tenure_months");
    expect(draft()).toContain("to predict churned.");
    // The three rows the rail shows, so the assistant can answer about any of them.
    expect(draft()).toContain("Preprocessing: Rescale numbers to a comparable range");
    expect(draft()).toContain("Evaluation: Cross-validation, scored on Weighted F1");
    // Models are NAMED, not counted — "3 model families" is the rail's terse form.
    expect(draft()).toContain("Models: Baseline, decision tree, and ensemble for comparison");
    expect(draft()).not.toContain("model families");
    expect(draft()).toMatch(/Here's my question: $/);
  });

  it("omits the plan rows entirely when there is no plan yet", async () => {
    // A failed generation still renders the rail (and the ask button), but there is no
    // plan to describe — the message must not emit empty "Preprocessing:" rows.
    requestExperimentPlan.mockRejectedValueOnce(new Error("planner down"));
    renderWithProviders(<SetupStage />, { route: "/setup" });
    const ask = await screen.findByRole("button", { name: "Ask about this experiment plan" });

    fireEvent.click(ask);

    expect(draft()).toContain("to predict churned.");
    expect(draft()).not.toContain("Preprocessing:");
    expect(draft()).not.toContain("Models:");
    expect(draft()).toMatch(/Here's my question: $/);
  });

  it("uses the grouping wording under clustering, with no target or plan rows", async () => {
    act(() => useWorkflowStore.setState({ taskType: "clustering" }));
    renderWithProviders(<SetupStage />, { route: "/setup" });
    const ask = await screen.findByRole("button", { name: "Ask about this setup" });

    fireEvent.click(ask);

    expect(draft()).toContain("The current setup will use the columns: ");
    // customer_id is in the fixture, so the rail's rowNoun is "your customers".
    expect(draft()).toContain("to sort your customers into 4 groups.");
    expect(draft()).not.toContain("to predict");
    expect(draft()).not.toContain("Preprocessing:");
  });
});

describe("SetupStage — metric editor", () => {
  const openModal = async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /Choose the winning score/i }));
    return screen.findByText(/Edit the winning score/);
  };

  it("shows the metric row with its current setting and the Recommended pill", async () => {
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await waitFor(() => expect(requestExperimentPlan).toHaveBeenCalled());
    const card = stepCard(/Choose the winning score/i);
    // plan fixture: primaryMetric "f1" + one secondary → "Weighted F1 + 1 more".
    expect(within(card).getByText("Weighted F1 + 1 more")).toBeInTheDocument();
    // primaryMetric === recommendedPrimaryMetric ("f1") → pill shows.
    expect(within(card).getByText("Recommended")).toBeInTheDocument();
  });

  it("opens the modal with the current primary checked and secondaries pre-ticked", async () => {
    await openModal();
    expect(screen.getByRole("radio", { name: /Weighted F1/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^Accuracy/i })).not.toBeChecked();
    // secondaryMetrics: ["accuracy"] → the accuracy checkbox is ticked. The primary (F1)
    // is hidden from "Also report" — a score can't be both the winner and a for-context
    // extra — so it has no secondary checkbox.
    expect(screen.getByRole("checkbox", { name: /^Accuracy/i })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /Weighted F1/i })).toBeNull();
  });

  it("hides the newly-chosen primary from the secondary list", async () => {
    await openModal();
    // Choose accuracy as the primary: its secondary checkbox disappears, and F1 (the old
    // primary) reappears as an enabled secondary choice.
    fireEvent.click(screen.getByRole("radio", { name: /^Accuracy/i }));
    expect(screen.queryByRole("checkbox", { name: /^Accuracy/i })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Weighted F1/i })).toBeEnabled();
  });

  it("does not leak checked state onto other scores when the primary changes", async () => {
    // Regression: a re-flowing secondary list that shared keys with the primary radios
    // made React mis-render checkbox state (switching primary showed unrelated scores as
    // ticked). Namespaced keys keep the hide behaviour safe.
    await openModal();
    // Start: only accuracy is a ticked secondary; kappa is not.
    expect(screen.getByRole("checkbox", { name: /Cohen's kappa/i })).not.toBeChecked();

    // Promote accuracy to primary → its checkbox is gone, and NO other score silently
    // becomes checked.
    fireEvent.click(screen.getByRole("radio", { name: /^Accuracy/i }));
    expect(screen.queryByRole("checkbox", { name: /^Accuracy/i })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Weighted F1/i })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Cohen's kappa/i })).not.toBeChecked();

    // Switch back to F1 as primary → accuracy reappears as a secondary but stays UNticked
    // (it was removed when promoted), and nothing else is ticked either.
    fireEvent.click(screen.getByRole("radio", { name: /Weighted F1/i }));
    expect(screen.getByRole("checkbox", { name: /^Accuracy/i })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Cohen's kappa/i })).not.toBeChecked();
  });

  it("saves the edited metrics as a new version and closes", async () => {
    await openModal();
    fireEvent.click(screen.getByRole("radio", { name: /Cohen's kappa/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() =>
      expect(updateMetrics).toHaveBeenCalledWith("expplan_test_v1", {
        primaryMetric: "kappa",
        // accuracy stays a secondary (kappa is the new primary, still excluded).
        secondaryMetrics: ["accuracy"],
      }),
    );
    await waitFor(() => expect(screen.queryByText(/Edit the winning score/)).toBeNull());
  });

  it("editing the metric returns a confirmed plan to a re-confirm state", async () => {
    getLatestExperimentPlan.mockResolvedValue({ ...plan, confirmed: true });
    renderWithProviders(<SetupStage />, { route: "/setup" });
    await screen.findAllByText("3 model families");

    fireEvent.click(await screen.findByRole("button", { name: /Choose the winning score/i }));
    fireEvent.click(await screen.findByRole("radio", { name: /Cohen's kappa/i }));
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    await waitFor(() => expect(updateMetrics).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /^Continue/i }));
    await waitFor(() => expect(confirmExperimentPlan).toHaveBeenCalledWith("expplan_test_v2"));
  });

  it("does not close and shows an error when the save fails", async () => {
    updateMetrics.mockRejectedValueOnce(new Error("save boom"));
    await openModal();
    fireEvent.click(screen.getByRole("button", { name: /Save changes/i }));

    expect(await screen.findByText(/Couldn't save your changes/)).toBeInTheDocument();
    expect(screen.getByText(/Edit the winning score/)).toBeInTheDocument();
  });
});
