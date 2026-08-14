/**
 * DomainStage real-only wiring (plan 07): the agent proposal (goal +
 * clarification) renders, and changing the task type persists via PUT. The
 * domainSpecifications API module is mocked so we assert the calls, not the network.
 *
 * Single-page layout (chip-grid redesign): question type + target column are chosen
 * via the topline selects; inputs render as a grid of chips and the target as its own
 * chip, each opening a shared detail modal (description, type, leakage) on click. The
 * target is set only from the topline select. There is no wizard/tabs/step-gating.
 */
import { StrictMode } from "react";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import type { ColumnDescriptions } from "@/api/columnDescriptions";
import type { ProblemSpecification } from "@/api/domainSpecifications";
import type { WekaColumnType } from "@/api/types";
import { askQuestionFor, pickAskTarget } from "@/features/assistant/screenContext";
import { DomainStage } from "@/features/domain/DomainStage";
import { useAssistantStore } from "@/store/assistantStore";
import { useUiStore } from "@/store/uiStore";
import { useWorkflowStore } from "@/store/workflowStore";
import { renderWithProviders, resetStores, seedChurnReal } from "@/test/renderWithProviders";

const DOMAIN_WELCOME = "You're on Domain — let's pin down what kind of question you're asking.";

const proposal: ProblemSpecification = {
  businessGoal: "Predict whether a customer will leave.",
  taskType: "classification",
  targetColumn: "churned",
  predictionUnit: "customer",
  positiveClass: "yes",
  successPriority: "catch_more_positive_cases",
  possibleLeakageColumns: ["contract_type"],
  possibleLeakageReasons: [
    {
      column: "contract_type",
      grounded: "A nominal column with two contract lengths.",
      groundedSource: "values" as const,
      theorized: "Long contracts are set at signup and rarely change.",
    },
  ],
  assumptions: ["A row is one customer."],
  clarificationRequired: true,
  clarificationQuestion: "Do you mean churn this month, or ever?",
};

const putDomainSpecification = vi.fn(() =>
  Promise.resolve({ datasetId: "dataset_test_001", version: 1 } as never),
);
const requestProblemSpecification = vi.fn(() => Promise.resolve(proposal));
// Defaults to "never cached" so every existing test (which assumes the LLM
// fallback always runs) keeps passing unchanged; cache-hit is covered explicitly.
const getTaskFramingProposal = vi.fn((): Promise<ProblemSpecification | null> =>
  Promise.resolve(null),
);
const fetchMe = vi.fn(() =>
  Promise.resolve({
    id: "user_test",
    email: "test@example.com",
    name: "Test User",
    mlExpertise: "advanced",
    createdAt: "2026-01-01T00:00:00Z",
  } as never),
);
// Every column of the churn fixture gets a drafted description by default — mirrors
// production, where the agent drafts one note per column (column_descriptions_service.py).
// seedChurnReal seeds `assumptions` from INITIAL_ASSUMPTIONS (mocks/fixtures.ts), and the
// seed-merge in useDomainSpec only applies a draft to a column that's still undocumented
// — so an already-seeded column's note stays exactly INITIAL_ASSUMPTIONS[col].join(" ").
// This default draft map mirrors that joined text for every seeded column so a fresh
// session reads as "at defaults" (Recommended pill) rather than "diverged". `churned` is
// reseeded to this exact single-note text in beforeEach (overriding INITIAL_ASSUMPTIONS'
// two-note default) so the many existing tests asserting on "Whether the customer left."
// keep passing unchanged.
const DEFAULT_COLUMN_DESCRIPTIONS: Record<string, string> = {
  customer_id: "Unique identifier for each customer — shared across our data sources.",
  tenure_months:
    "How many months the customer has been subscribed. Likely a strong predictor — long-tenured customers tend to stay.",
  monthly_charges:
    "What the customer pays per month, in dollars. Higher charges may correlate with churn if value isn't perceived.",
  contract_type:
    "Length of the customer's contract commitment. Month-to-month customers historically churn more than annual.",
  payment_method:
    "How the customer pays each cycle. Electronic check users have shown higher churn in similar datasets.",
  support_tickets:
    "Number of support tickets opened in the last 90 days. Frustration signal — many tickets often precedes churn.",
  avg_session_min:
    "Average minutes spent in-product per session. Engagement proxy; lower values suggest disengagement.",
  plan_tier:
    "Subscription tier (Basic, Standard, Premium). Premium users often have stickier usage patterns.",
  churned: "Whether the customer left.",
};
const requestColumnDescriptions = vi.fn(
  (): Promise<ColumnDescriptions> =>
    // Default: the welcome already exists (welcomeCreated false), so unrelated tests
    // don't inject a chat bubble. The injection path is covered explicitly below.
    Promise.resolve({
      descriptions: DEFAULT_COLUMN_DESCRIPTIONS,
      welcomeText: null,
      welcomeCreated: false,
    }),
);
// Defaults to "never cached" so every existing test (which assumes the LLM
// fallback always runs) keeps passing unchanged; cache-hit is covered explicitly.
const requestExploreColumnNarratives = vi.fn(() => Promise.resolve({ descriptions: {} }));
const getColumnDescriptions = vi.fn((): Promise<ColumnDescriptions | null> =>
  Promise.resolve(null),
);

vi.mock("@/api/domainSpecifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/domainSpecifications")>();
  return {
    ...actual,
    putDomainSpecification: (...args: unknown[]) => putDomainSpecification(...(args as [])),
    requestProblemSpecification: (...args: unknown[]) =>
      requestProblemSpecification(...(args as [])),
    getTaskFramingProposal: (...args: unknown[]) => getTaskFramingProposal(...(args as [])),
  };
});


// Full-dataset evidence behind the column modal's "Your data" strip. `balance`-shaped:
// a spike at 0 with a long right tail, so the skew sentence and the dominant-value
// warning both have real numbers to fire on.
const MONTHLY_HISTOGRAM = {
  attribute: "monthly_charges",
  type: "numeric",
  missing: 0,
  bins: [
    { lo: 0, hi: 10, count: 60 },
    { lo: 10, hi: 20, count: 20 },
    { lo: 20, hi: 30, count: 10 },
    { lo: 30, hi: 40, count: 6 },
    { lo: 40, hi: 50, count: 4 },
  ],
};
const MONTHLY_SUMMARY = {
  name: "monthly_charges",
  type: "numeric",
  count: 100,
  missing: 0,
  distinct: 40,
  numeric: { min: 0, max: 50, mean: 12, median: 5, stdDev: 14 },
  valueCounts: { "0": 55, "10": 20, "25": 15, "40": 10 },
};
const getDatasetHistogram = vi.fn(() => Promise.resolve(MONTHLY_HISTOGRAM as never));
const getDatasetProfile = vi.fn(() =>
  Promise.resolve({ summary: [MONTHLY_SUMMARY] } as never),
);

vi.mock("@/api/datasets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasets")>();
  return {
    ...actual,
    getDatasetHistogram: (...args: unknown[]) => getDatasetHistogram(...(args as [])),
    getDatasetProfile: (...args: unknown[]) => getDatasetProfile(...(args as [])),
  };
});

vi.mock("@/api/columnDescriptions", () => ({
  requestColumnDescriptions: (...args: unknown[]) => requestColumnDescriptions(...(args as [])),
  getColumnDescriptions: (...args: unknown[]) => getColumnDescriptions(...(args as [])),
}));

// Column narratives are OFF by default (resolves to no descriptions), matching the previous
// behaviour where this module was unmocked and its request simply failed. Tests that care
// about the narrative override it per-case with mockResolvedValueOnce.
vi.mock("@/api/exploreColumnNarratives", () => ({
  requestExploreColumnNarratives: (...args: unknown[]) =>
    requestExploreColumnNarratives(...(args as [])),
}));

vi.mock("@/api/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/auth")>();
  return {
    ...actual,
    fetchMe: (...args: unknown[]) => fetchMe(...(args as [])),
  };
});

beforeEach(() => {
  resetStores();
  seedChurnReal();
  // seedChurnReal seeds "churned" from INITIAL_ASSUMPTIONS (two notes, fixture-authored
  // demo copy) — override it to the single-note text DEFAULT_COLUMN_DESCRIPTIONS drafts,
  // so a freshly-seeded session's notes match the mocked agent draft exactly (Recommended
  // pill) without having to change what dozens of other tests assert on for "churned".
  useWorkflowStore.setState({
    assumptions: {
      ...useWorkflowStore.getState().assumptions,
      "f1:churned": [DEFAULT_COLUMN_DESCRIPTIONS.churned],
    },
  });
  putDomainSpecification.mockClear();
  requestProblemSpecification.mockClear();
  getTaskFramingProposal.mockClear();
  getTaskFramingProposal.mockResolvedValue(null);
  requestColumnDescriptions.mockClear();
  getColumnDescriptions.mockClear();
  getColumnDescriptions.mockResolvedValue(null);
  requestExploreColumnNarratives.mockClear();
  requestExploreColumnNarratives.mockResolvedValue({ descriptions: {} });
  fetchMe.mockClear();
});
afterEach(() => {
  resetStores();
  // Tests that swap in a different profile (e.g. a constant column) use a persistent
  // mockImplementation, so restore the default here or it leaks into later tests.
  getDatasetProfile.mockImplementation(() => Promise.resolve({ summary: [MONTHLY_SUMMARY] } as never));
  getDatasetHistogram.mockImplementation(() => Promise.resolve(MONTHLY_HISTOGRAM as never));
});

describe("DomainStage (real-only)", () => {
  it("renders the agent proposal's clarification question", async () => {
    // The business goal is no longer shown in the rail (the summary sentence is the
    // rail title now); the clarification question is the remaining visible proof the
    // proposal loaded.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestProblemSpecification).toHaveBeenCalledTimes(1));

    expect(await screen.findByText(/Do you mean churn this month/)).toBeInTheDocument();
  });

  it("uses the cached proposal and skips the LLM call when one already exists", async () => {
    getTaskFramingProposal.mockResolvedValueOnce(proposal);
    renderWithProviders(<DomainStage />, { route: "/domain" });

    await waitFor(() => expect(getTaskFramingProposal).toHaveBeenCalledWith("dataset_test_001"));
    expect(await screen.findByText(/Do you mean churn this month/)).toBeInTheDocument();
    expect(requestProblemSpecification).not.toHaveBeenCalled();
  });

  it("falls back to the LLM call when no cached proposal exists yet", async () => {
    // beforeEach already defaults getTaskFramingProposal to resolve null.
    renderWithProviders(<DomainStage />, { route: "/domain" });

    await waitFor(() => expect(getTaskFramingProposal).toHaveBeenCalledWith("dataset_test_001"));
    await waitFor(() => expect(requestProblemSpecification).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Do you mean churn this month/)).toBeInTheDocument();
  });

  it("persists a PUT when the task type changes", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestProblemSpecification).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalled());
    const lastCall = putDomainSpecification.mock.calls.at(-1) as unknown as [
      string,
      { taskType: string },
    ];
    expect(lastCall[0]).toBe("dataset_test_001");
    expect(lastCall[1].taskType).toBe("regression");
  });

  it("flushes a PUT on Continue when the framing was only auto-detected", async () => {
    // seedChurnReal sets taskType/target in the store WITHOUT going through the
    // wrapped setters (mirrors useWorkflowCoupling's auto-detect). The spec must still
    // reach the backend when the user clicks Continue — the bug that stranded Setup.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestProblemSpecification).toHaveBeenCalled());

    putDomainSpecification.mockClear(); // ignore any auto-detect persist; assert the flush
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/i }));

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalled());
    const [datasetId, payload] = putDomainSpecification.mock.calls.at(-1) as unknown as [
      string,
      { taskType: string; targetColumn: string | null },
    ];
    expect(datasetId).toBe("dataset_test_001");
    expect(payload.taskType).toBe("classification");
    expect(payload.targetColumn).toBe("churned");
  });

  it("persists the auto-detected framing on entry (before Continue)", async () => {
    // The once-per-dataset auto-persist effect writes the spec as soon as the store
    // holds a complete framing, so the workflow gate is consistent even pre-Continue.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalled());
    const payload = (putDomainSpecification.mock.calls.at(-1) as unknown as [string, { taskType: string }])[1];
    expect(payload.taskType).toBe("classification");
  });

  it("seeds a drafted note into an empty column on entry", async () => {
    // Start with no notes so seeding has something to fill.
    useWorkflowStore.setState({ assumptions: {} });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalledTimes(1));

    // The drafted note for `churned` lands in the assumptions store (keyed by fileId:col).
    await waitFor(() => {
      const notes = useWorkflowStore.getState().assumptions["f1:churned"] || [];
      expect(notes).toContain("Whether the customer left.");
    });
    // And renders in the detail modal — open the target chip, then its Description tab.
    openColumn("churned");
    openTab("Description");
    expect(await screen.findByDisplayValue("Whether the customer left.")).toBeInTheDocument();
  });

  it("uses the cached descriptions and skips the LLM call when a draft already exists", async () => {
    useWorkflowStore.setState({ assumptions: {} });
    getColumnDescriptions.mockResolvedValueOnce({
      descriptions: { churned: "Cached note for churned." },
      welcomeCreated: false,
      welcomeText: null,
    });
    renderWithProviders(<DomainStage />, { route: "/domain" });

    await waitFor(() => expect(getColumnDescriptions).toHaveBeenCalledWith("dataset_test_001"));
    await waitFor(() => {
      const notes = useWorkflowStore.getState().assumptions["f1:churned"] || [];
      expect(notes).toContain("Cached note for churned.");
    });
    expect(requestColumnDescriptions).not.toHaveBeenCalled();
  });

  it("falls back to the LLM call when no cached draft exists yet", async () => {
    // beforeEach already defaults getColumnDescriptions to resolve null.
    useWorkflowStore.setState({ assumptions: {} });
    renderWithProviders(<DomainStage />, { route: "/domain" });

    await waitFor(() => expect(getColumnDescriptions).toHaveBeenCalledWith("dataset_test_001"));
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const notes = useWorkflowStore.getState().assumptions["f1:churned"] || [];
      expect(notes).toContain("Whether the customer left.");
    });
  });

  it("seeds notes even under StrictMode double-invoke (regression)", async () => {
    // StrictMode mounts → unmounts → remounts effects in dev. The first seeding run
    // is cancelled by the unmount; the guard must not block the remount from applying.
    useWorkflowStore.setState({ assumptions: {} });
    renderWithProviders(
      <StrictMode>
        <DomainStage />
      </StrictMode>,
      { route: "/domain" },
    );
    await waitFor(() => {
      const notes = useWorkflowStore.getState().assumptions["f1:churned"] || [];
      expect(notes).toContain("Whether the customer left.");
    });
  });

  it("does not overwrite a note the user already wrote", async () => {
    useWorkflowStore.setState({ assumptions: { "f1:churned": ["my own note"] } });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalled());

    await waitFor(() => {
      const notes = useWorkflowStore.getState().assumptions["f1:churned"] || [];
      expect(notes).toEqual(["my own note"]); // drafted note did not overwrite it
    });
  });

  it("does not inject the welcome from useDomainSpec (it now arrives via re-hydrate)", async () => {
    // Even when the backend reports welcomeCreated, the hook must not inject — the
    // welcome appears via useStageTranscript's transcript merge, not from here.
    requestColumnDescriptions.mockResolvedValueOnce({
      descriptions: { churned: "Whether the customer left." },
      welcomeText: DOMAIN_WELCOME,
      welcomeCreated: true,
    });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalled());

    // Give any (incorrect) injection a chance to run, then assert none happened.
    await Promise.resolve();
    const welcomes = useAssistantStore
      .getState()
      .messages.filter((m) => m.text.startsWith(DOMAIN_WELCOME));
    expect(welcomes).toHaveLength(0);
  });

  // The recommended target's own card also carries a "Recommended" pill, so a plain
  // screen.findByText("Recommended") can match two elements at once — scope the
  // topline assertion to .dom-topline so it targets only the topline's pill.
  const toplinePill = () => document.querySelector(".dom-topline .pill.good");

  // --- Chip-grid + detail-modal helpers ------------------------------------
  // The two column sections are now a grid of input chips (.dom-chip) plus a
  // target chip (.dom-target-chip); clicking either opens the shared detail
  // modal (rendered inside the ExploreModal shell, role="dialog"). These helpers
  // find a chip by its column name and open its modal.
  const inputChipByName = (name: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(".dom-chip")).find(
      (el) => el.textContent?.trim() === name,
    );
  const chipByName = (name: string): HTMLElement | undefined => {
    const target = document.querySelector<HTMLElement>(".dom-target-chip");
    if (target && target.textContent?.trim() === name) return target;
    return inputChipByName(name);
  };
  const openColumn = (name: string) => {
    const chip = chipByName(name);
    if (!chip) throw new Error(`no column chip named "${name}"`);
    fireEvent.click(chip);
  };
  const detailModal = () => document.querySelector(".xp-modal") as HTMLElement | null;
  const closeModal = () => {
    // The detail modal uses the framed layout (header bar + footer), so its dismiss is the
    // header's ghost close button / footer Cancel — not the old floating `.xp-modal-close`.
    const close = screen.queryByRole("button", { name: "Close" });
    if (close) fireEvent.click(close);
  };
  /**
   * Commit the detail modal's edits. Edits are buffered in the modal and only persisted on
   * Save changes (the footer says "Cancel / Save changes", so it means it) — every test that
   * drives a control inside the modal and then asserts a PUT must save first.
   */
  const saveModal = () =>
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
  /** Switch the open detail modal to one of its tabs. */
  const openTab = (label: "Model" | "Type" | "Description") =>
    fireEvent.click(screen.getByRole("tab", { name: label }));
  // The detail modal's type <select>. The modal opens on the Model tab, so reaching the
  // type control means switching to Type first.
  const openTypeSelect = async (name: string) => {
    openColumn(name);
    openTab("Type");
    return screen.findByLabelText("Change this column's type");
  };

  it("shows the Recommended pill in the topline when the framing matches the proposal", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });

    // seedChurnReal already matches the proposal (classification / churned).
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    expect(toplinePill()).toHaveTextContent("Recommended");
    expect(screen.queryByRole("button", { name: /reset to defaults/i })).not.toBeInTheDocument();
  });

  it("swaps the pill for Reset to defaults once the selection diverges, and back on re-match", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });

    await waitFor(() => expect(toplinePill()).toBeNull());
    expect(await screen.findByRole("button", { name: /reset to defaults/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "classification" },
    });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
  });

  it("Reset to defaults restores both fields in exactly one PUT", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });
    await screen.findByRole("button", { name: /reset to defaults/i });
    putDomainSpecification.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /reset to defaults/i }));

    expect(useWorkflowStore.getState().taskType).toBe("classification");
    expect(useWorkflowStore.getState().targetCol).toBe("f1:churned");

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalledTimes(1));
    const payload = (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { taskType: string; targetColumn: string | null },
      ]
    )[1];
    expect(payload.taskType).toBe("classification");
    expect(payload.targetColumn).toBe("churned");

    await waitFor(() => expect(toplinePill()).not.toBeNull());
  });

  it("Reset to defaults reverts an edited column note back to its drafted description", async () => {
    // Start with no notes so the seed's drafted note actually lands (mirrors the
    // "seeds a drafted note into an empty column" test above).
    useWorkflowStore.setState({ assumptions: {} });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalled());
    // Wait for the drafted note to land before editing it (avoids a race with the seed).
    await waitFor(() => {
      const notes = useWorkflowStore.getState().assumptions["f1:churned"] || [];
      expect(notes).toContain("Whether the customer left.");
    });

    act(() => {
      useWorkflowStore.setState({
        assumptions: { ...useWorkflowStore.getState().assumptions, "f1:churned": ["edited by user"] },
      });
    });
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });
    await screen.findByRole("button", { name: /reset to defaults/i });
    putDomainSpecification.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /reset to defaults/i }));

    expect(useWorkflowStore.getState().assumptions["f1:churned"]).toEqual([
      "Whether the customer left.",
    ]);
    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalledTimes(1));
    const payload = (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { columns: { name: string; description?: string }[] },
      ]
    )[1];
    const churnedCol = payload.columns.find((c) => c.name === "churned");
    expect(churnedCol?.description).toBe("Whether the customer left.");
  });

  it("Reset to defaults clears the note for a column with no drafted description", async () => {
    // Override the default draft so contract_type specifically has no drafted note.
    requestColumnDescriptions.mockResolvedValueOnce({
      descriptions: Object.fromEntries(
        Object.entries(DEFAULT_COLUMN_DESCRIPTIONS).filter(([col]) => col !== "contract_type"),
      ),
      welcomeText: null,
      welcomeCreated: false,
    });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalled());
    act(() => {
      useWorkflowStore.setState({
        assumptions: {
          ...useWorkflowStore.getState().assumptions,
          "f1:contract_type": ["a note the user wrote"],
        },
      });
    });
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });
    await screen.findByRole("button", { name: /reset to defaults/i });

    fireEvent.click(screen.getByRole("button", { name: /reset to defaults/i }));

    expect(useWorkflowStore.getState().assumptions["f1:contract_type"]).toEqual([]);
  });

  it("swaps the pill for Reset to defaults when a column note is edited away from its draft, and back when reverted", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    act(() => {
      useWorkflowStore.setState({
        assumptions: {
          ...useWorkflowStore.getState().assumptions,
          "f1:contract_type": ["edited by user"],
        },
      });
    });
    await waitFor(() => expect(toplinePill()).toBeNull());
    expect(await screen.findByRole("button", { name: /reset to defaults/i })).toBeInTheDocument();

    act(() => {
      useWorkflowStore.setState({
        assumptions: {
          ...useWorkflowStore.getState().assumptions,
          "f1:contract_type": [DEFAULT_COLUMN_DESCRIPTIONS.contract_type],
        },
      });
    });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
  });

  it("swaps the pill for Reset to defaults when a column's WEKA type is changed away from its real type", async () => {
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));
    act(() => useWorkflowStore.setState({ files }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });
    saveModal();

    await waitFor(() => expect(toplinePill()).toBeNull());
    expect(await screen.findByRole("button", { name: /reset to defaults/i })).toBeInTheDocument();
  });

  it("Reset to defaults clears a column's typeOverride back to its real type", async () => {
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));
    act(() => useWorkflowStore.setState({ files }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });
    // Save commits the override AND closes the modal — closing alone would discard it.
    saveModal();
    await screen.findByRole("button", { name: /reset to defaults/i });
    putDomainSpecification.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /reset to defaults/i }));

    expect(useWorkflowStore.getState().typeOverrides["f1:monthly_charges"]).toBeUndefined();
    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalledTimes(1));
    const payload = (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { columns: { name: string; typeOverride?: string }[] },
      ]
    )[1];
    expect(payload.columns.find((c) => c.name === "monthly_charges")?.typeOverride).toBeUndefined();
    await waitFor(() => expect(toplinePill()).not.toBeNull());
  });

  it("Reset to defaults restores both a note edit and a type-override edit in one PUT", async () => {
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));
    act(() => useWorkflowStore.setState({ files }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    act(() => {
      useWorkflowStore.setState({
        assumptions: {
          ...useWorkflowStore.getState().assumptions,
          "f1:contract_type": ["edited by user"],
        },
      });
    });
    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });
    closeModal();
    await screen.findByRole("button", { name: /reset to defaults/i });
    putDomainSpecification.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /reset to defaults/i }));

    expect(useWorkflowStore.getState().assumptions["f1:contract_type"]).toEqual([
      DEFAULT_COLUMN_DESCRIPTIONS.contract_type,
    ]);
    expect(useWorkflowStore.getState().typeOverrides["f1:monthly_charges"]).toBeUndefined();
    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toplinePill()).not.toBeNull());
  });

  it("flags a leakage-suspect column's chip with a warning, and shows the agent's reason once its modal opens", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull()); // proposal landed

    // The leakage-flagged input chip carries the warn style + warn dot.
    const leakChip = inputChipByName("contract_type")!;
    expect(leakChip).toHaveClass("is-warn");
    expect(leakChip.querySelector(".dom-chip-warn")).not.toBeNull();

    // The reason only appears once the chip's detail modal is opened.
    expect(
      screen.queryByText("Long contracts are set at signup and rarely change."),
    ).not.toBeInTheDocument();
    fireEvent.click(leakChip);
    const modal = detailModal()!;
    expect(
      within(modal).getByText(/Long contracts are set at signup and rarely change\./),
    ).toBeInTheDocument();
  });

  // --- topline / preview layout -------------------------------------------------

  it("nests the predict preview inside the topline card", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // One card: the preview renders inside the topline, not as a sibling below it.
    const nested = document.querySelector(".dom-topline .dom-topline-extra .dom-preview-inner");
    expect(nested).not.toBeNull();
    // The old standalone preview card is gone.
    expect(document.querySelector(".dom-preview")).toBeNull();
    // The controls keep their own row inside the card.
    expect(document.querySelector(".dom-topline .dom-topline-fields")).not.toBeNull();
  });

  it("leaves the preview wrapper empty when no task type is chosen", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    act(() => {
      useWorkflowStore.setState({ taskType: null, targetCol: null });
    });

    // PredictPreview returns null without a task type. The wrapper must then have no
    // rendered children so the `:empty` rule can hide its separator + padding —
    // otherwise the card shows a stray rule above nothing.
    await waitFor(() => {
      const extra = document.querySelector(".dom-topline-extra");
      expect(extra).not.toBeNull();
      expect(extra!.childElementCount).toBe(0);
    });
  });

  it("splits the detail modal into Model/Type/Description, opening on Model", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    openColumn("monthly_charges");
    const modal = detailModal()!;

    // Model is the default: decide WHETHER to use the column before HOW to read it.
    expect(screen.getByRole("tab", { name: "Model" })).toHaveAttribute("aria-selected", "true");
    expect(within(modal).getByLabelText("Include this column in the model")).toBeInTheDocument();
    // Inactive panels are unmounted, not merely hidden.
    expect(within(modal).queryByLabelText("Change this column's type")).not.toBeInTheDocument();
    expect(within(modal).queryByLabelText(/^Description for /)).not.toBeInTheDocument();

    openTab("Type");
    // This fixture's column isn't convertible, so the Type panel shows the locked message
    // rather than a <select> — either way the panel swapped and Model's control is gone.
    expect(await within(modal).findByText(/type can't be converted/i)).toBeInTheDocument();
    expect(within(modal).queryByLabelText("Include this column in the model")).not.toBeInTheDocument();

    openTab("Description");
    expect(within(modal).getByLabelText(/^Description for /)).toBeInTheDocument();
    expect(within(modal).queryByLabelText("Change this column's type")).not.toBeInTheDocument();
  });

  it("explains the target's Model tab instead of leaving it empty", async () => {
    // The target can't be excluded and can't leak to itself, so its Model tab has no
    // controls — it must say why rather than render blank.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    openColumn("churned");
    const modal = detailModal()!;
    expect(within(modal).queryByLabelText("Include this column in the model")).not.toBeInTheDocument();
    expect(within(modal).getByText(/always part of the task/i)).toBeInTheDocument();
  });

  it("shows the generic excluded message with no AI-interpretation block", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    openColumn("monthly_charges");
    const modal = detailModal()!;
    fireEvent.click(within(modal).getByLabelText("Include this column in the model"));

    // Excluding is the user's own call, so it is stated plainly — the agent never
    // supplies a "why excluded" reason and no interpretation block is rendered.
    expect(
      within(modal).getByText(/the model won't learn from this column/),
    ).toBeInTheDocument();
    expect(modal.querySelector(".dom-detail-exclude-reason")).toBeNull();
  });

  it("excludes nothing on arrival — the agent never proposes exclusions", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // Every non-target column is available to the model: the grid's "N of M" counts all
    // inputs, and no chip is de-emphasized as excluded.
    await waitFor(() => {
      const label = screen.getByText(/· \d+ of \d+ columns/).textContent!;
      const [, active, total] = label.match(/· (\d+) of (\d+) columns/)!;
      expect(Number(active)).toBe(Number(total) - 1); // only the target is held out
    });
    expect(document.querySelectorAll(".is-excluded")).toHaveLength(0);
    expect(useWorkflowStore.getState().excludedCols).toEqual([]);
  });

  it("excludes a column via its modal and persists role=excluded + excludedColumns", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    putDomainSpecification.mockClear();

    openColumn("monthly_charges");
    const modal = detailModal()!;
    // Unchecking "Include in the model" excludes the column.
    const includeToggle = within(modal).getByLabelText("Include this column in the model");
    expect(includeToggle).toBeChecked();
    fireEvent.click(includeToggle);
    saveModal();

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalled());
    const payload = (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { columns: { name: string; role: string }[]; excludedColumns: string[] },
      ]
    )[1];
    expect(payload.excludedColumns).toContain("monthly_charges");
    expect(payload.columns.find((c) => c.name === "monthly_charges")?.role).toBe("excluded");
    // The target is never marked excluded.
    expect(payload.columns.find((c) => c.name === "churned")?.role).toBe("target");
    // The store reflects the toggle and the chip is de-emphasized.
    expect(useWorkflowStore.getState().excludedCols).toContain("f1:monthly_charges");
    closeModal();
    await waitFor(() => {
      expect(inputChipByName("monthly_charges")!).toHaveClass("is-excluded");
    });
  });

  // The tiered labels appear in BOTH the topline and the rail (that's the point —
  // they stay consistent), so scope rail assertions to the .dom-rail container.
  const railWithin = () => within(document.querySelector(".dom-rail") as HTMLElement);

  // Regression: the rail used to derive its count as (total - target), ignoring
  // exclusions, so excluding a column left the grid reading "N-1 of M" while the rail
  // still claimed N. Both now read the same DomainStage-computed activeInputCount.
  it("drops the excluded column from BOTH the grid count and the rail count", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // Baseline: read the grid's "N of M" straight off the DOM, then assert the rail
    // already agrees with it (rather than hardcoding the fixture's column count).
    const gridCount = () => {
      const label = screen.getByText(/· \d+ of \d+ columns/).textContent!;
      const [, active, total] = label.match(/· (\d+) of (\d+) columns/)!;
      return { active: Number(active), total: Number(total) };
    };
    const { active: before, total } = gridCount();
    expect(railWithin().getByText(`${before} selected`)).toBeInTheDocument();

    openColumn("monthly_charges");
    fireEvent.click(
      within(detailModal()!).getByLabelText("Include this column in the model"),
    );
    // Save commits the exclusion and closes the modal.
    saveModal();

    // Both counts drop by exactly one, together; the total is unchanged.
    await waitFor(() => {
      expect(screen.getByText(`· ${before - 1} of ${total} columns`)).toBeInTheDocument();
    });
    expect(gridCount()).toEqual({ active: before - 1, total });
    expect(railWithin().getByText(`${before - 1} selected`)).toBeInTheDocument();
  });

  it("tiers the Current-setup rail copy by expertise (advanced default)", async () => {
    // Default mock user is advanced; churn fixture is classification + boolean target.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    const rail = railWithin();

    // Advanced summary sentence + advanced tiered row labels.
    expect(rail.getByText(/Trains on the remaining features to classify/)).toBeInTheDocument();
    expect(rail.getByText("Task type")).toBeInTheDocument(); // QUESTION_TYPE_ROW_LABEL.advanced
    expect(rail.getByText("Target variable")).toBeInTheDocument(); // targetLabelFor advanced
    expect(rail.getByText("Input features")).toBeInTheDocument(); // INPUT_COLUMNS_LABEL.advanced
    // Eyebrow stays fixed; task VALUE echoes the picked option (advanced label = canonical).
    expect(rail.getByText("Current setup")).toBeInTheDocument();
    expect(rail.getByText("Classification")).toBeInTheDocument();
  });

  it("tiers the Current-setup rail copy for a beginner", async () => {
    fetchMe.mockResolvedValueOnce({
      id: "user_test",
      email: "test@example.com",
      name: "Test User",
      mlExpertise: "beginner",
      createdAt: "2026-01-01T00:00:00Z",
    } as never);
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    const rail = railWithin();

    // Beginner summary sentence + beginner rail labels (summary nouns, not the
    // topline's instructional "Pick one").
    expect(rail.getByText(/the model will guess whether/i)).toBeInTheDocument();
    expect(rail.getByText("What you're doing")).toBeInTheDocument(); // QUESTION_TYPE_ROW_LABEL.beginner
    expect(rail.getByText("Columns to learn from")).toBeInTheDocument(); // INPUT_SECTION_LABEL.beginner
    // Task VALUE echoes the picked beginner option, not the canonical "Classification".
    expect(rail.getByText("Guess the value")).toBeInTheDocument();
    // Beginner target label is the short-noun section label (not the topline question).
    expect(rail.getByText("The column to predict")).toBeInTheDocument();
    // Eyebrow still fixed.
    expect(rail.getByText("Current setup")).toBeInTheDocument();
  });

  it("splits the leakage reason into a grounded fact and a theorized why", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    openColumn("contract_type");
    const modal = detailModal()!;

    // Scoped to the leakage box: the AI narrative on this same tab uses the identical
    // grounded/theorized blocks, so an unscoped querySelector would match whichever comes
    // first in the DOM rather than the leakage reason this test is about.
    // Grounded block: the fact + its source label (from the column's values).
    const grounded = modal.querySelector(".dom-detail-warn .xp-modal-grounded")!;
    expect(grounded).not.toBeNull();
    expect(within(grounded as HTMLElement).getByText("From this column's values")).toBeInTheDocument();
    expect(
      within(grounded as HTMLElement).getByText(/A nominal column with two contract lengths\./),
    ).toBeInTheDocument();

    // Theorized block: the model's inference, labelled and separate from the fact.
    const theorized = modal.querySelector(".dom-detail-warn .xp-modal-theorized")!;
    expect(theorized).not.toBeNull();
    expect(within(theorized as HTMLElement).getByText("AI Interpretation")).toBeInTheDocument();
    expect(
      within(theorized as HTMLElement).getByText(/Long contracts are set at signup/),
    ).toBeInTheDocument();
  });

  it("never shows a leakage warning on the target's own card, even if it's in the agent's leakage list", async () => {
    requestProblemSpecification.mockResolvedValueOnce({
      ...proposal,
      possibleLeakageColumns: ["churned"], // the seeded target itself
      possibleLeakageReasons: [
        { column: "churned", grounded: null, groundedSource: null, theorized: "Should never render." },
      ],
    });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // The target's own chip never gets the leakage warn style...
    const targetChip = document.querySelector(".dom-target-chip") as HTMLElement;
    expect(targetChip.textContent?.trim()).toBe("churned");
    expect(targetChip).not.toHaveClass("is-warn");

    // ...and its detail modal shows no leakage warning banner.
    openColumn("churned");
    const modal = detailModal()!;
    expect(modal.querySelector(".dom-detail-warn")).toBeNull();
    expect(within(modal).queryByText("Should never render.")).not.toBeInTheDocument();
  });

  it("shows the current target in its own chip and keeps it out of the input grid, live as the target changes", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const targetChipText = () =>
      document.querySelector(".dom-target-chip")?.textContent?.trim();
    // The seeded target renders in the target card, not the input grid.
    expect(targetChipText()).toBe("churned");
    expect(inputChipByName("churned")).toBeUndefined();

    // tenure_months is numeric, so it's only a valid target under regression — switch
    // the task type first (this also clears the now-incompatible nominal target).
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });
    fireEvent.change(screen.getByLabelText(/target variable/i), {
      target: { value: "f1:tenure_months" },
    });
    // The target chip updates the instant the target changes, and the old target
    // (churned) rejoins the input grid.
    expect(targetChipText()).toBe("tenure_months");
    expect(inputChipByName("tenure_months")).toBeUndefined();
    expect(inputChipByName("churned")).not.toBeUndefined();
  });

  it("persists a PUT when the target select in the topline is changed", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // tenure_months is numeric, so it's only offered as a target under regression.
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });
    putDomainSpecification.mockClear();
    fireEvent.change(screen.getByLabelText(/target variable/i), {
      target: { value: "f1:tenure_months" },
    });

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalled());
    const payload = (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { targetColumn: string | null },
      ]
    )[1];
    expect(payload.targetColumn).toBe("tenure_months");
  });

  // ---- Buffering contract (Cancel / Save changes) ------------------------------
  //
  // The column modal buffers every edit and commits on Save changes, so the footer means
  // what it says. These pin that contract: without them a regression back to instant-save
  // would leave "Cancel" silently keeping the user's edit.

  it("Cancel discards a type change without persisting anything", async () => {
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));
    act(() => useWorkflowStore.setState({ files }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    putDomainSpecification.mockClear();

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    // Nothing reached the store or the wire.
    expect(useWorkflowStore.getState().typeOverrides["f1:monthly_charges"]).toBeUndefined();
    expect(putDomainSpecification).not.toHaveBeenCalled();
  });

  it("keeps Save changes disabled until something is edited", async () => {
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));
    act(() => useWorkflowStore.setState({ files }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    expect(screen.getByRole("button", { name: /save changes/i })).toBeDisabled();

    fireEvent.change(select, { target: { value: "nominal" } });
    expect(screen.getByRole("button", { name: /save changes/i })).toBeEnabled();
  });

  it("commits a type and its binning options together in ONE put", async () => {
    // The whole reason DomainStage commits the draft as a single snapshot: four sequential
    // handlers would each rebuild the snapshot from the same stale render and clobber
    // one another (the options landing against the previous type).
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    putDomainSpecification.mockClear();

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });
    fireEvent.change(await screen.findByLabelText("Number of bins"), {
      target: { value: "7" },
    });
    saveModal();

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalledTimes(1));
    const col = lastColumn("monthly_charges");
    expect(col?.typeOverride).toBe("nominal_binned");
    expect(col?.bins).toBe(7);
  });

  it("persists a typeOverride when a column's WEKA type is changed", async () => {
    // Enrich a numeric column with the WEKA-native metadata a real upload carries, so the
    // type-override <select> renders (mock fixtures omit it and fall back to a static label).
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));
    act(() => useWorkflowStore.setState({ files }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());
    putDomainSpecification.mockClear();

    // Open the monthly_charges chip's detail modal to reach its type <select>.
    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });
    saveModal();

    await waitFor(() => expect(putDomainSpecification).toHaveBeenCalled());
    const payload = (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { columns: { name: string; typeOverride?: string }[] },
      ]
    )[1];
    const col = payload.columns.find((c) => c.name === "monthly_charges");
    expect(col?.typeOverride).toBe("nominal");
    // Columns the user didn't touch carry no override.
    expect(payload.columns.find((c) => c.name === "tenure_months")?.typeOverride).toBeUndefined();
  });

  it("hides the target select under clustering (all columns remain as inputs)", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "clustering" },
    });

    expect(screen.queryByLabelText(/target column/i)).not.toBeInTheDocument();
  });

  it("offers only numeric columns as the target under regression, but keeps every column's card", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });

    // contract_type is categorical — no longer offered as a target...
    expect(
      within(screen.getByLabelText(/target variable/i)).queryByRole("option", {
        name: /contract_type/,
      }),
    ).not.toBeInTheDocument();
    // ...but its card is still present (editable), just without a way to target it.
    expect(screen.getByText("contract_type")).toBeInTheDocument();

    // tenure_months is numeric — still offered.
    expect(
      within(screen.getByLabelText(/target variable/i)).getByRole("option", {
        name: /tenure_months/,
      }),
    ).toBeInTheDocument();
  });

  it("offers only nominal columns as the target under classification, but keeps every column's card", async () => {
    // seedChurnReal defaults to classification. churned (boolean) and contract_type
    // (categorical) are nominal; tenure_months / monthly_charges are numeric.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // tenure_months is numeric — not offered as a classification target...
    expect(
      within(screen.getByLabelText(/target variable/i)).queryByRole("option", {
        name: /tenure_months/,
      }),
    ).not.toBeInTheDocument();
    // ...but its input chip is still present (editable), just not targetable.
    expect(inputChipByName("tenure_months")).not.toBeUndefined();

    // contract_type is categorical (nominal) — still offered.
    expect(
      within(screen.getByLabelText(/target variable/i)).getByRole("option", {
        name: /contract_type/,
      }),
    ).toBeInTheDocument();
  });

  it("clears a numeric target when switching from regression to classification", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    // Pick a numeric target under regression...
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "regression" },
    });
    fireEvent.change(screen.getByLabelText(/target variable/i), {
      target: { value: "f1:tenure_months" },
    });
    expect(useWorkflowStore.getState().targetCol).toBe("f1:tenure_months");

    // ...switch to classification — the numeric target is no longer valid, so it clears.
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "classification" },
    });
    expect(useWorkflowStore.getState().targetCol).toBeNull();
  });

  it("explains the empty target list when classification has no nominal columns", async () => {
    // Rebuild the fixture so every column is numeric — no valid classification target.
    const files = useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) => ({
        ...c,
        type: "numeric" as const,
        wekaType: "numeric" as const,
      })),
    }));
    act(() => useWorkflowStore.setState({ files, taskType: "classification", targetCol: null }));

    renderWithProviders(<DomainStage />, { route: "/domain" });
    // No valid target ⇒ the framing never becomes "Recommended", so wait on the
    // empty-state message itself rather than the topline pill.
    await screen.findByText(/no categorical columns to predict/i);
    // No target select is rendered, and Continue stays disabled.
    expect(screen.queryByLabelText(/target variable/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();
  });

  it("Continue is disabled until a target exists, and enabled once one is chosen", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    act(() => {
      useWorkflowStore.setState({ targetCol: null });
    });
    expect(screen.getByRole("button", { name: /^Continue$/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/target variable/i), {
      target: { value: "f1:churned" },
    });
    expect(screen.getByRole("button", { name: /^Continue$/i })).not.toBeDisabled();
  });

  it("Continue is enabled with task + target even when a column note is cleared", async () => {
    // task type + target are seeded by seedChurnReal; clear all notes.
    useWorkflowStore.setState({ assumptions: {} });
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(requestProblemSpecification).toHaveBeenCalled());

    const continueBtn = screen.getByRole("button", { name: /^Continue$/i });
    expect(continueBtn).not.toBeDisabled();
  });

  // ---- Type-override options (binning + categories) ----------------------------
  //
  // The panel under the Type dropdown exposes real WEKA flags, so these assert the
  // constraints that keep an un-runnable combination off the wire: the supervised
  // discretiser takes no bin count, and options never outlive the type that owns them.
  // `fetchMe` reports mlExpertise "advanced", so the strategy control renders.

  const numericMonthlyCharges = () =>
    useWorkflowStore.getState().files.map((f) => ({
      ...f,
      columns: f.columns.map((c) =>
        c.name === "monthly_charges"
          ? {
              ...c,
              wekaType: "numeric" as const,
              convertibleTo: ["nominal", "nominal_binned"] as WekaColumnType[],
            }
          : c,
      ),
    }));

  const lastColumns = () =>
    (
      putDomainSpecification.mock.calls.at(-1) as unknown as [
        string,
        { columns: Record<string, unknown>[] },
      ]
    )[1].columns;

  const lastColumn = (name: string) => lastColumns().find((c) => c.name === name);

  it("shows no option controls until a convertible type is chosen", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    await openTypeSelect("monthly_charges");
    // Still plain numeric — nothing to configure.
    expect(screen.queryByLabelText("Number of bins")).not.toBeInTheDocument();
  });

  it("persists the tier default strategy and bin count for a binned cast", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });

    const slider = await screen.findByLabelText("Number of bins");
    fireEvent.change(slider, { target: { value: "6" } });
    saveModal();

    await waitFor(() => {
      const col = lastColumn("monthly_charges");
      expect(col?.typeOverride).toBe("nominal_binned");
      expect(col?.bins).toBe(6);
      // "advanced" (per fetchMe) keeps WEKA's own equal-width default.
      expect(col?.binStrategy).toBe("width");
    });
  });

  it("hides the bin count for the target-guided strategy and never sends it", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });

    const slider = await screen.findByLabelText("Number of bins");
    fireEvent.change(slider, { target: { value: "8" } });

    // The churn fixture's target is nominal, so the strategy is offered.
    fireEvent.click(await screen.findByRole("button", { name: "Guided by target" }));

    // supervised.attribute.Discretize has no -B, so the control disappears...
    await waitFor(() => expect(screen.queryByLabelText("Number of bins")).not.toBeInTheDocument());
    saveModal();
    // ...and the count must not reach the wire, or WEKA fails with "Illegal options".
    await waitFor(() => {
      const col = lastColumn("monthly_charges");
      expect(col?.binStrategy).toBe("supervised");
      expect(col?.bins).toBeUndefined();
      expect(col?.binAuto).toBeUndefined();
    });
  });

  it("drops binning options when the column is switched to plain categories", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });
    fireEvent.change(await screen.findByLabelText("Number of bins"), {
      target: { value: "12" },
    });
    // Commit the binned cast so there are real stored options for the switch below to drop.
    saveModal();
    await waitFor(() => expect(lastColumn("monthly_charges")?.bins).toBe(12));

    // Re-open and switch to plain categories: the binning fields must not survive.
    const select2 = await openTypeSelect("monthly_charges");
    fireEvent.change(select2, { target: { value: "nominal" } });
    saveModal();

    await waitFor(() => {
      const col = lastColumn("monthly_charges");
      expect(col?.typeOverride).toBe("nominal");
      expect(col?.bins).toBeUndefined();
      expect(col?.binStrategy).toBeUndefined();
    });
  });

  it("persists the rare-value threshold for a categories cast", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });

    const merge = await screen.findByLabelText("Merge values seen in fewer than");
    fireEvent.change(merge, { target: { value: "20" } });
    saveModal();

    await waitFor(() => expect(lastColumn("monthly_charges")?.mergeMin).toBe(20));
  });

  it("Reset to defaults clears the binning options too", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });
    fireEvent.change(await screen.findByLabelText("Number of bins"), {
      target: { value: "4" },
    });
    // Save commits the binning options (and closes the modal) so Reset has something to clear.
    saveModal();
    await waitFor(() =>
      expect(useWorkflowStore.getState().typeOverrideOptions["f1:monthly_charges"]).toBeTruthy(),
    );

    fireEvent.click(await screen.findByRole("button", { name: /reset to defaults/i }));

    expect(useWorkflowStore.getState().typeOverrideOptions).toEqual({});
    await waitFor(() => {
      const col = lastColumn("monthly_charges");
      expect(col?.typeOverride).toBeUndefined();
      expect(col?.bins).toBeUndefined();
    });
  });


  // ---- "Your data" strip + honest captions -------------------------------------
  //
  // The strip renders the column's REAL distribution in every type state; the type only
  // changes the annotation over it. These assert the epistemic contract: exact boundaries
  // are labelled, estimates are not, unknowable ones draw nothing, and no state ever shows
  // the fabricated copy this redesign replaced.

  it("shows exact stats for a plain numeric column, with no chart", async () => {
    // A plain numeric column isn't transformed, so there's nothing to preview — the stats
    // carry the same facts the density stripe used to restate less precisely.
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    openColumn("monthly_charges");
    openTab("Type");

    // Section heading carries the real row count from the summary.
    expect(await screen.findByText(/Your data · 100 rows/)).toBeInTheDocument();
    // Stats row is real, not synthesized.
    await waitFor(() => expect(screen.getByText("median")).toBeInTheDocument());
    // mean (12) > median (5) by more than 0.25 stdDev -> the skew sentence is true here.
    expect(screen.getByText(/long tail of larger values/)).toBeInTheDocument();
    // No chart: the band and its annotations are gone, not merely hidden.
    expect(document.querySelector(".dom-stripe-wrap")).toBeNull();
    expect(screen.queryByText(/half of rows have/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Each band below is a slice/)).not.toBeInTheDocument();
  });

  it("never renders the fabricated captions the redesign removed", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });
    await screen.findByLabelText(/Number of (groups|bins)/);

    // The old preview promised a count WEKA does not honour, and asserted a rationale
    // the system never acted on.
    expect(screen.queryByText(/bins holding roughly the same number of rows/)).toBeNull();
    expect(screen.queryByText(/That's why/)).toBeNull();
    expect(screen.queryByText(/bar heights are this column's real distribution/)).toBeNull();
  });

  it("previews binned groups as a table, exact for equal-width and marked for equal-size", async () => {
    // The table replaced the boundary-line overlay. Its epistemic job is unchanged:
    // equal-width figures are facts, equal-size figures are estimates and must say so.
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });

    // Advanced tier defaults to equal-width: counts come from WEKA, so no "≈" anywhere.
    const table = await waitFor(() => {
      const el = document.querySelector(".bin-preview table");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(within(table).queryByText(/≈/)).not.toBeInTheDocument();
    expect(screen.getByText(/These boundaries are exact/)).toBeInTheDocument();

    // Equal-size: every figure is an estimate and carries the marker.
    fireEvent.click(screen.getByRole("button", { name: "Equal-size groups" }));
    await waitFor(() =>
      expect(document.querySelector(".bin-preview")!.textContent).toContain("≈"),
    );
    expect(screen.getByText(/Ranges and counts are estimates/)).toBeInTheDocument();
  });

  it("shows no table when WEKA decides the cut points at training time", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });
    fireEvent.click(await screen.findByRole("button", { name: "Guided by target" }));

    // Nothing is knowable in advance, so listing groups would be a fabrication.
    await waitFor(() => expect(document.querySelector(".bin-preview")).toBeNull());
    expect(screen.getAllByText(/depend on the target column/).length).toBeGreaterThan(0);
    // The count is WEKA's to choose, and "none found" collapses the column to one group —
    // the outcome most worth warning about, so the caption must keep saying it.
    expect(screen.getAllByText(/single (bin|group)/).length).toBeGreaterThan(0);
  });

  it("warns that a dominant value may yield fewer groups than requested", async () => {
    // 55 of 100 rows share "0" — equal-size binning cannot split a tie run, so WEKA
    // under-delivers. This fires BEFORE training, from real per-value counts.
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });
    fireEvent.click(await screen.findByRole("button", { name: "Equal-size groups" }));

    expect(await screen.findByText(/may\s+return fewer/)).toBeInTheDocument();
  });

  it("lists the categories cast's values in a table and flips rows as the merge slider moves", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });

    // Values are NAMED, not just drawn — the bars only had them in a tooltip.
    const table = await waitFor(() => {
      const el = document.querySelector(".bin-preview table");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // valueCounts: 0->55, 10->20, 25->15, 40->10, most frequent first.
    expect(within(table).getByText("0")).toBeInTheDocument();
    expect(within(table).getByText("55")).toBeInTheDocument();
    // Nothing is merged while the threshold is off, so no status column yet.
    expect(within(table).queryByText(/merged → other/)).not.toBeInTheDocument();

    const merge = screen.getByLabelText("Merge values seen in fewer than");
    fireEvent.change(merge, { target: { value: "15" } });

    // Only "40" (10 rows) falls below 15 — "25" sits at 15 and survives (-N is a minimum).
    await waitFor(() =>
      expect(document.querySelectorAll(".bp-status-merged").length).toBe(1),
    );
    // ...and the "other" summary row totals what it becomes.
    expect(document.querySelector(".bp-row-total")).toBeInTheDocument();
  });

  it("renders the categories table even when the histogram fetch fails", async () => {
    // Regression: `unavailable` was derived from the HISTOGRAM, but this table reads
    // per-value counts off the summary and never touches the histogram. A failed or
    // inapplicable histogram request suppressed a table that had all the data it needed.
    getDatasetHistogram.mockRejectedValue(new Error("502") as never);
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });

    await waitFor(() => expect(document.querySelector(".bin-preview table")).not.toBeNull());
    expect(screen.queryByText("Preview unavailable for this dataset.")).not.toBeInTheDocument();
  });

  it("recomputes the merge caption with no extra network request", async () => {
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal" } });

    const merge = await screen.findByLabelText("Merge values seen in fewer than");
    await waitFor(() => expect(getDatasetProfile).toHaveBeenCalled());
    const callsBefore = getDatasetProfile.mock.calls.length + getDatasetHistogram.mock.calls.length;

    fireEvent.change(merge, { target: { value: "15" } });

    // valueCounts: 0->55, 10->20, 25->15, 40->10. Below 15: just the value "40".
    expect(await screen.findByText(/1 of 40 values appear in fewer than 15 rows/)).toBeInTheDocument();
    expect(
      getDatasetProfile.mock.calls.length + getDatasetHistogram.mock.calls.length,
    ).toBe(callsBefore);
  });

  it("degrades to a placeholder when the distribution can't be loaded", async () => {
    getDatasetHistogram.mockRejectedValueOnce(new Error("502") as never);
    getDatasetProfile.mockRejectedValueOnce(new Error("502") as never);
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });

    // A labelled placeholder, not a hidden section and not a fabricated chart.
    expect(await screen.findByText("Preview unavailable for this dataset.")).toBeInTheDocument();
    // The controls still work — only the evidence is missing.
    expect(screen.getByLabelText(/Number of (groups|bins)/)).toBeInTheDocument();
  });

  it("blocks grouping on a constant column", async () => {
    // Persistent (not `...Once`): the profile query can be issued more than once across
    // the modal's mount, and every call must see the constant column.
    getDatasetProfile.mockImplementation(
      () =>
        Promise.resolve({
          summary: [
            { name: "monthly_charges", type: "numeric", count: 100, missing: 0, distinct: 1 },
          ],
        }) as never,
    );
    act(() => useWorkflowStore.setState({ files: numericMonthlyCharges() }));
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(toplinePill()).not.toBeNull());

    const select = await openTypeSelect("monthly_charges");
    fireEvent.change(select, { target: { value: "nominal_binned" } });

    expect(await screen.findByText(/grouping adds nothing/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Number of (groups|bins)/)).toBeNull();
  });

});

describe('DomainStage "Ask about this setup" seeded message', () => {
  const askButton = () => screen.getByRole("button", { name: "Ask about this setup" });
  const draft = () => useUiStore.getState().composerDraft;

  beforeEach(() => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
  });

  it("names the columns the model uses and the target it predicts", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(screen.getByLabelText(/task type/i)).toBeInTheDocument());

    fireEvent.click(askButton());

    // Columns, not a bare count — the assistant can't reason about "8 inputs".
    expect(draft()).toContain("The current model will use the columns: ");
    expect(draft()).toContain("tenure_months");
    expect(draft()).toContain("to predict churned.");
    expect(draft()).toMatch(/Here's my question: $/);
    // The target is predicted, never also listed as an input.
    expect(draft()).not.toMatch(/columns:[^\n]*churned/);
  });

  it("leaves excluded columns out of the list, matching the rail's count", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(screen.getByLabelText(/task type/i)).toBeInTheDocument());
    act(() => useWorkflowStore.setState({ excludedCols: ["f1:monthly_charges"] }));

    fireEvent.click(askButton());

    // Regression guard: the old copy counted inputCols, which ignores exclusions, so it
    // could claim more inputs than the rail's "N selected" showed.
    expect(draft()).not.toContain("monthly_charges");
    expect(draft()).toContain("tenure_months");
  });

  it("uses the find-groups wording under clustering, with no target", async () => {
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(screen.getByLabelText(/task type/i)).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/task type/i), {
      target: { value: "clustering" },
    });

    fireEvent.click(askButton());

    expect(draft()).toContain("to find groups of similar rows.");
    expect(draft()).not.toContain("to predict");
    // Clustering keeps every column as an input, target included.
    expect(draft()).toContain("churned");
  });
});

describe("DomainStage worked example", () => {
  it("declares a question ABOUT the example, without pasting the dataset into it", async () => {
    // The contrast with "Ask about this setup" above is the whole point: that control
    // spells out every column by name, this one names nothing but the target. The example
    // table draws a real sampled row, so anything more would leak it.
    //
    // Only the declaration is asserted here — that clicking it while armed seeds this
    // string and disarms the mode is useAskMode's contract, covered in its own tests.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(screen.getByLabelText(/task type/i)).toBeInTheDocument());

    const declared = document.querySelector(".dom-example")?.getAttribute("data-ask-question");
    expect(declared).toContain("`churned` cell blank, then filled in");
    expect(declared).not.toContain("The current model will use the columns");
    expect(declared).not.toContain("tenure_months");
    expect(declared).not.toContain("monthly_charges");
  });
});

describe("DomainStage summary rail — point-and-ask targets", () => {
  it("makes each rail row askable on its own, not as one whole-rail blob", async () => {
    // Against the REALLY rendered rail, not a hand-built fixture: screenContext's own
    // tests pin the resolution rule, but only this one fails if SummaryRail's markup is
    // restructured so the rows stop matching ASK_TARGET_SELECTOR.
    renderWithProviders(<DomainStage />, { route: "/domain" });
    await waitFor(() => expect(screen.getByLabelText(/task type/i)).toBeInTheDocument());

    const rows = Array.from(document.querySelectorAll<HTMLElement>(".dom-summary-row"));
    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      // Regression: these used to resolve up to section.setup-plan, so clicking any row
      // asked about the entire rail (eyebrow, heading, both buttons) at once.
      expect(pickAskTarget(row.querySelector(".val"))).toBe(row);

      // The question carries the label AND the value — the pair is the askable unit —
      // and nothing from the surrounding card. Built from the two spans rather than
      // row.textContent because elementText() separates element boundaries with a space.
      const [label, value] = Array.from(row.querySelectorAll("span")).map((s) => s.textContent);
      const question = askQuestionFor(row);
      expect(question).toBe(`What does "${label} ${value}" mean?`);
      expect(question).not.toContain("Current setup");
      expect(question).not.toContain("Ask about this setup");
    }
  });
});
