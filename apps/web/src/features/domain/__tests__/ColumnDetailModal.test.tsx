/**
 * ColumnDetailModal — tab layout and the placement of the AI column narrative.
 *
 * Tested at the component level rather than through DomainStage: the narrative reaches the
 * modal as a plain prop, and driving it end-to-end would mean satisfying the narratives
 * hook's familiarity gate for an assertion that is purely about layout.
 *
 * The placement is the point. The narrative is evidence for the include/exclude decision, so
 * it belongs on the Model tab beneath that toggle — not above the tab strip (where it used to
 * be) and not on Type/Description.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ColumnNarrativeView } from "@/api/exploreColumnNarratives";
import { useUiStore } from "@/store/uiStore";

import { ColumnDetailModal, leakageFollowUpQuestion } from "../ColumnDetailModal";
import type { DomainColumn } from "../columnTypes";
import { useTypeQuestions } from "../useTypeQuestions";

// The Type tab's follow-up questions come from an LLM call. Mock the hook rather than the
// network: these tests are about whether the row renders and what it does when clicked.
vi.mock("../useTypeQuestions", () => ({ useTypeQuestions: vi.fn() }));
const mockedTypeQuestions = vi.mocked(useTypeQuestions);

/** Drive the mocked hook's return value for one test. */
function setTypeQuestions(data: string[] | undefined, isLoading = false) {
  mockedTypeQuestions.mockReturnValue({ data, isLoading } as ReturnType<
    typeof useTypeQuestions
  >);
}

beforeEach(() => {
  // Default: no questions, so the pre-existing tests see the modal exactly as before.
  setTypeQuestions(undefined);
});

const col = {
  key: "file_1:age",
  name: "age",
  type: "numeric",
  wekaType: "numeric",
  convertibleTo: [],
} as unknown as DomainColumn;

const NARRATIVE: ColumnNarrativeView = {
  grounded: "The age column contains numeric values ranging from 18 to 95.",
  groundedSource: "values",
  theorized: "Age is likely an important factor in subscription likelihood.",
};

function renderModal(over: Partial<Parameters<typeof ColumnDetailModal>[0]> = {}) {
  // The modal prefetches the distribution chart's data, so it needs a QueryClient even
  // though no datasetId is supplied here (the queries stay disabled).
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ColumnDetailModal
        col={col}
        isTarget={false}
        assumptions={{}}
        onCommit={vi.fn()}
        onClose={vi.fn()}
        {...over}
      />
    </QueryClientProvider>,
  );
}

// The leak block deliberately shares .dom-detail-narrative (one design for both states of the
// slot), so `:not(.dom-detail-warn)` is what isolates the plain narrative from it.
const panel = () =>
  document.querySelector<HTMLElement>(".dom-detail-narrative:not(.dom-detail-warn)");
const openTab = (name: "Model" | "Type" | "Description") =>
  fireEvent.click(screen.getByRole("tab", { name }));

describe("ColumnDetailModal narrative placement", () => {
  it("renders the narrative on the Model tab, under the include/exclude decision", () => {
    renderModal({ narrative: NARRATIVE });

    const found = panel()!;
    expect(found).not.toBeNull();
    expect(within(found).getByText("From this column's values")).toBeInTheDocument();
    expect(within(found).getByText(/ranging from 18 to 95/)).toBeInTheDocument();
    expect(within(found).getByText("AI Interpretation")).toBeInTheDocument();
    expect(within(found).getByText(/important factor in subscription/)).toBeInTheDocument();

    // The decision it informs comes FIRST — the narrative is evidence beneath it.
    const toggle = screen.getByLabelText("Include this column in the model");
    expect(
      toggle.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps the narrative off the Type and Description tabs", () => {
    renderModal({ narrative: NARRATIVE });

    openTab("Type");
    expect(panel()).toBeNull();
    openTab("Description");
    expect(panel()).toBeNull();
    openTab("Model");
    expect(panel()).not.toBeNull();
  });

  it("renders nothing at all when there is no narrative", () => {
    // No placeholder, no empty bordered block — the section simply isn't there.
    renderModal();
    expect(panel()).toBeNull();
  });

  it("still shows the narrative for the target, which has no exclude toggle", () => {
    renderModal({ isTarget: true, narrative: NARRATIVE });

    expect(screen.queryByLabelText("Include this column in the model")).not.toBeInTheDocument();
    expect(screen.getByText(/always part of the task/i)).toBeInTheDocument();
    expect(panel()).not.toBeNull();
  });

  const LEAKAGE = {
    column: "age",
    grounded: "A date column that is empty for active customers.",
    groundedSource: "values",
    theorized: "Only set after a customer has already churned.",
  } as const;

  it("hides the narrative when the column is flagged as a possible leak", () => {
    // The leak warning below carries its own grounded/theorized blocks, so the near-identical
    // narrative is suppressed rather than stacked above it.
    renderModal({ narrative: NARRATIVE, leakage: true, leakageReason: LEAKAGE });

    // The standalone narrative block is gone...
    expect(panel()).toBeNull();
    expect(screen.queryByText(/ranging from 18 to 95/)).not.toBeInTheDocument();
    // ...but the leak warning (with its own AI Interpretation) is still shown.
    expect(document.querySelector(".dom-detail-warn")).not.toBeNull();
    expect(screen.getByText("Possible data leak")).toBeInTheDocument();
    expect(screen.getByText(/Only set after a customer has already churned/)).toBeInTheDocument();
  });

  it("keeps the narrative when leakage is flagged on the TARGET (which never leaks to itself)", () => {
    // showLeakage is `leakage && !isTarget`, so a leakage flag on the target is inert — the
    // warning is not shown and the narrative must therefore stay visible.
    renderModal({ isTarget: true, narrative: NARRATIVE, leakage: true, leakageReason: LEAKAGE });

    expect(document.querySelector(".dom-detail-warn")).toBeNull();
    expect(panel()).not.toBeNull();
  });
});

describe('ColumnDetailModal "Discuss with assistant" pill', () => {
  const LEAKAGE = {
    column: "age",
    grounded: "A date column that is empty for active customers.",
    groundedSource: "values",
    theorized: "Only set after a customer has already churned.",
  } as const;

  const expectedMessage = (interpretation: string) =>
    `Explain the AI Interpretation: "${interpretation}"\n\n` +
    "Can you expand on this? What does it mean in practical terms for my prediction?";

  it("renders under the narrative interpretation and seeds the composer with it quoted", async () => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    renderModal({ narrative: NARRATIVE });

    const pill = screen.getByRole("button", { name: /discuss with assistant/i });
    await userEvent.click(pill);

    expect(useUiStore.getState().composerDraft).toBe(expectedMessage(NARRATIVE.theorized));
    expect(useUiStore.getState().composerWiggleNonce).toBe(1);
  });

  it("renders under the leak interpretation and seeds the composer with the leak reason", async () => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    renderModal({ leakage: true, leakageReason: LEAKAGE });

    // The narrative is suppressed while a leak is flagged, so this pill belongs to the leak block.
    const pill = screen.getByRole("button", { name: /discuss with assistant/i });
    await userEvent.click(pill);

    expect(useUiStore.getState().composerDraft).toBe(expectedMessage(LEAKAGE.theorized));
    expect(useUiStore.getState().composerWiggleNonce).toBe(1);
  });
});

describe('ColumnDetailModal "Ask a follow-up in chat" row (leak only)', () => {
  const LEAKAGE = {
    column: "age",
    grounded: "A date column that is empty for active customers.",
    groundedSource: "values",
    theorized: "Only set after a customer has already churned.",
  } as const;

  // ChatPills puts an explicit role="listitem" on each pill button, which overrides the
  // implicit button role — so this queries listitem, not button.
  const leakPill = () =>
    screen.queryByRole("listitem", { name: "Ask in chat: " + leakageFollowUpQuestion(col.name) });

  it("offers the data-leak question, named for this column, and seeds the composer with it", async () => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    renderModal({ leakage: true, leakageReason: LEAKAGE });

    // The question names the column the user is actually looking at, not its storage key.
    expect(screen.getByText("What is data leak in context of age?")).toBeInTheDocument();
    expect(screen.getByText("Ask a follow-up in chat")).toBeInTheDocument();

    await userEvent.click(leakPill()!);

    expect(useUiStore.getState().composerDraft).toBe(leakageFollowUpQuestion(col.name));
    expect(useUiStore.getState().composerWiggleNonce).toBe(1);
  });

  it("coexists with the Discuss pill rather than replacing it", () => {
    renderModal({ leakage: true, leakageReason: LEAKAGE });

    // Two distinct chat entry points: Discuss quotes THIS column's interpretation back,
    // the follow-up asks what data leakage is at all.
    expect(screen.getByRole("button", { name: /discuss with assistant/i })).toBeInTheDocument();
    expect(leakPill()).not.toBeNull();
  });

  it("does not render when there is no leak", () => {
    renderModal({ narrative: NARRATIVE });
    expect(leakPill()).toBeNull();
    expect(screen.queryByText("Ask a follow-up in chat")).not.toBeInTheDocument();
  });

  it("does not render for a leak flagged on the target, which never leaks to itself", () => {
    // showLeakage is `leakage && !isTarget`, so the whole leak block — row included — is inert.
    renderModal({ isTarget: true, leakage: true, leakageReason: LEAKAGE });
    expect(leakPill()).toBeNull();
  });

  it("stays on the Model tab, off Type and Description", () => {
    renderModal({ leakage: true, leakageReason: LEAKAGE });

    openTab("Type");
    expect(leakPill()).toBeNull();
    openTab("Description");
    expect(leakPill()).toBeNull();
    openTab("Model");
    expect(leakPill()).not.toBeNull();
  });
});

describe('ColumnDetailModal Type tab "Ask a follow-up in chat" row', () => {
  const TYPE_QS = [
    "Why is age left as a raw number?",
    "What would grouping age change?",
  ];

  const LEAKAGE = {
    column: "age",
    grounded: "A date column that is empty for active customers.",
    groundedSource: "values",
    theorized: "Only set after a customer has already churned.",
  } as const;

  const typePill = (q: string) =>
    screen.queryByRole("listitem", { name: "Ask in chat: " + q });

  it("renders the generated questions on the Type tab and seeds the composer", async () => {
    useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
    setTypeQuestions(TYPE_QS);
    renderModal();

    openTab("Type");
    expect(screen.getByText("Ask a follow-up in chat")).toBeInTheDocument();
    expect(typePill(TYPE_QS[0])).not.toBeNull();

    await userEvent.click(typePill(TYPE_QS[0])!);
    expect(useUiStore.getState().composerDraft).toBe(TYPE_QS[0]);
    expect(useUiStore.getState().composerWiggleNonce).toBe(1);
  });

  // The Model tab's row is leak-gated; this one is NOT. If someone later moves it inside a
  // `showLeakage` guard, these are the tests that catch it.
  it("renders for a column with NO leak flag", () => {
    setTypeQuestions(TYPE_QS);
    renderModal({ leakage: false });

    openTab("Type");
    expect(typePill(TYPE_QS[0])).not.toBeNull();
  });

  it("renders for a flagged column too", () => {
    setTypeQuestions(TYPE_QS);
    renderModal({ leakage: true, leakageReason: LEAKAGE });

    openTab("Type");
    expect(typePill(TYPE_QS[0])).not.toBeNull();
  });

  it("renders for the target, whose type is locked", () => {
    setTypeQuestions(TYPE_QS);
    renderModal({ isTarget: true });

    openTab("Type");
    expect(typePill(TYPE_QS[0])).not.toBeNull();
  });

  it("stays on the Type tab, off Model and Description", () => {
    setTypeQuestions(TYPE_QS);
    renderModal();

    // Model is the default tab — the row must not be there.
    expect(typePill(TYPE_QS[0])).toBeNull();
    openTab("Type");
    expect(typePill(TYPE_QS[0])).not.toBeNull();
    openTab("Description");
    expect(typePill(TYPE_QS[0])).toBeNull();
  });

  it("renders no row when the generation returned nothing", () => {
    // A mock fixture or a failed call — no pills, never a stale or empty row.
    setTypeQuestions([]);
    renderModal();

    openTab("Type");
    expect(screen.queryByText("Ask a follow-up in chat")).not.toBeInTheDocument();
  });

  it("shows the skeleton while the questions are still generating", () => {
    setTypeQuestions(undefined, true);
    renderModal();

    openTab("Type");
    // ChatPills keeps the labelled shell and shimmers in place of the pills.
    expect(screen.getByText("Ask a follow-up in chat")).toBeInTheDocument();
    expect(screen.getByLabelText("Loading follow-up questions")).toBeInTheDocument();
  });
});
