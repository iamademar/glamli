/**
 * ColumnModal — the Explore column detail modal. Covers the wider modal size
 * variant and the provenance-split narrative slot (grounded vs. theorized).
 */
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ColumnNarrativeView } from "@/api/exploreColumnNarratives";
import type { Column, Fixture, PreviewRow } from "@/api/types";
import { useUiStore } from "@/store/uiStore";
import { renderWithProviders } from "@/test/renderWithProviders";

import { ColumnModal } from "../ColumnModal";
import { buildQualityModel } from "../explore-stats";

const COLUMNS: Column[] = [{ name: "age", type: "numeric" }];

const FIXTURE: Fixture = {
  name: "bank-full.csv",
  size: "4 MB",
  rows: 3,
  cols: 1,
  blurb: "",
  columns: COLUMNS,
  preview: [[30], [42], [55]],
};

function renderModal(
  narrative: ColumnNarrativeView | undefined,
  opts: {
    narrativeLoading?: boolean;
    questions?: string[];
    questionsLoading?: boolean;
    onClose?: () => void;
  } = {},
) {
  const rows: PreviewRow[] = FIXTURE.preview;
  const quality = buildQualityModel(FIXTURE, FIXTURE.preview, undefined);
  return renderWithProviders(
    <ColumnModal
      col={COLUMNS[0]}
      colIndex={0}
      fixture={FIXTURE}
      rows={rows}
      targetCtx={{ resolvable: true, targetColName: null }}
      quality={quality}
      questions={opts.questions}
      questionsLoading={opts.questionsLoading}
      narrative={narrative}
      narrativeLoading={opts.narrativeLoading}
      onClose={opts.onClose ?? (() => {})}
    />,
  );
}

describe("ColumnModal", () => {
  it("renders at the wide modal size", () => {
    renderModal(undefined);
    expect(document.querySelector(".xp-modal--wide")).toBeInTheDocument();
  });

  it("renders the grounded and theorized parts as separate labelled blocks", () => {
    renderModal({
      grounded: "Your notes describe this as the customer's age in years.",
      groundedSource: "dictionary",
      theorized: "Age often predicts campaign response, so it may matter here.",
    });
    // Grounded block: labelled by its source, plain styling.
    expect(screen.getByText("From your data dictionary")).toBeInTheDocument();
    expect(
      screen.getByText("Your notes describe this as the customer's age in years."),
    ).toBeInTheDocument();
    // Theorized block: labelled "AI interpretation", muted callout.
    expect(screen.getByText("AI interpretation")).toBeInTheDocument();
    expect(
      screen.getByText("Age often predicts campaign response, so it may matter here."),
    ).toBeInTheDocument();
    expect(document.querySelector(".xp-modal-grounded")).toBeInTheDocument();
    expect(document.querySelector(".xp-modal-theorized")).toBeInTheDocument();
  });

  it("uses the values label when the grounded part came from the column's values", () => {
    renderModal({
      grounded: "A numeric column ranging over the customers' ages.",
      groundedSource: "values",
      theorized: "Likely a demographic predictor.",
    });
    expect(screen.getByText("From this column's values")).toBeInTheDocument();
  });

  it("shows only the theorized block when nothing is grounded", () => {
    renderModal({
      grounded: null,
      groundedSource: null,
      theorized: "Probably the customer's age at contact time.",
    });
    expect(document.querySelector(".xp-modal-grounded")).not.toBeInTheDocument();
    expect(document.querySelector(".xp-modal-theorized")).toBeInTheDocument();
    expect(
      screen.getByText("Probably the customer's age at contact time."),
    ).toBeInTheDocument();
  });

  it("omits both blocks when no narrative is available", () => {
    renderModal(undefined);
    expect(document.querySelector(".xp-modal-grounded")).not.toBeInTheDocument();
    expect(document.querySelector(".xp-modal-theorized")).not.toBeInTheDocument();
    expect(document.querySelector(".xp-modal-description")).not.toBeInTheDocument();
  });

  // --- redesigned structure (screenshot-aligned) --------------------------------

  it("shows the type badge inline in the modal header", () => {
    renderModal(undefined);
    const head = document.querySelector(".xp-modal-head");
    expect(head).toBeInTheDocument();
    // The header carries the column name and the type badge on one row.
    expect(head!.querySelector(".xp-modal-title")).toHaveTextContent("age");
    expect(head!.querySelector(".xp-chip")).toHaveTextContent("Numeric");
    expect(head!.querySelector(".xp-modal-dot")).toBeInTheDocument();
  });

  it("renders the AI-interpretation callout AFTER the distribution chart", () => {
    renderModal({
      grounded: null,
      groundedSource: null,
      theorized: "Age often predicts campaign response.",
    });
    const cardwrap = document.querySelector(".xp-modal-cardwrap")!;
    const theorized = document.querySelector(".xp-modal-theorized")!;
    expect(cardwrap).toBeInTheDocument();
    expect(theorized).toBeInTheDocument();
    // DOM order: the chart (cardwrap) comes before the AI-interpretation block.
    expect(
      cardwrap.compareDocumentPosition(theorized) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("rolls low-frequency categories into a single “N more…” bar", () => {
    // A category column with more than the top-N cutoff (4) distinct values.
    const cats = ["a", "b", "c", "d", "e", "f", "g"];
    const col: Column = { name: "job", type: "categorical" };
    const fixture: Fixture = {
      name: "bank-full.csv",
      size: "4 MB",
      rows: cats.length * 2,
      cols: 1,
      blurb: "",
      columns: [col],
      // Two rows per category so none looks unique (avoids the "ID-like" branch).
      preview: cats.flatMap((c) => [[c], [c]]),
    };
    const rows: PreviewRow[] = fixture.preview;
    const quality = buildQualityModel(fixture, fixture.preview, undefined);
    renderWithProviders(
      <ColumnModal
        col={col}
        colIndex={0}
        fixture={fixture}
        rows={rows}
        targetCtx={{ resolvable: true, targetColName: null }}
        quality={quality}
        questions={undefined}
        narrative={undefined}
        onClose={() => {}}
      />,
    );
    // 7 categories, top-4 shown → a "3 more…" rollup row.
    const rollup = document.querySelector(".xp-bar-row--more");
    expect(rollup).toBeInTheDocument();
    expect(rollup).toHaveTextContent(/\bmore…/);
  });

  // --- loading states -----------------------------------------------------------

  it("shows a narrative skeleton while the description is still generating", () => {
    renderModal(undefined, { narrativeLoading: true });
    const loading = document.querySelector(".xp-modal-narrative-loading");
    expect(loading).toBeInTheDocument();
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading!.querySelectorAll(".skel").length).toBeGreaterThan(0);
    // The real blocks stay absent until content actually arrives.
    expect(document.querySelector(".xp-modal-grounded")).not.toBeInTheDocument();
    expect(document.querySelector(".xp-modal-theorized")).not.toBeInTheDocument();
  });

  it("prefers the real narrative over the skeleton once it has arrived", () => {
    renderModal(
      {
        grounded: "Age in years.",
        groundedSource: "values",
        theorized: "Probably the customer's age at contact time.",
      },
      { narrativeLoading: true },
    );
    expect(document.querySelector(".xp-modal-narrative-loading")).not.toBeInTheDocument();
    expect(document.querySelector(".xp-modal-grounded")).toBeInTheDocument();
    expect(document.querySelector(".xp-modal-theorized")).toBeInTheDocument();
  });

  it("does not show a narrative skeleton once the fetch has settled with nothing", () => {
    // A dataset whose generation produced no narrative must not shimmer forever.
    renderModal(undefined, { narrativeLoading: false });
    expect(document.querySelector(".xp-modal-narrative-loading")).not.toBeInTheDocument();
  });

  it("shows skeleton pills while the follow-up questions are generating", () => {
    renderModal(undefined, { questionsLoading: true });
    const wrap = document.querySelector(".xp-pills-wrap");
    expect(wrap).toBeInTheDocument();
    // The label stays so the row reads as "loading", not "missing".
    expect(screen.getByText("Ask a follow-up in chat")).toBeInTheDocument();
    expect(wrap!.querySelectorAll(".skel").length).toBeGreaterThan(0);
    // No real pills yet.
    expect(document.querySelector(".xp-pill")).not.toBeInTheDocument();
  });

  it("renders the real pills instead of the skeleton once questions arrive", () => {
    renderModal(undefined, { questions: ["What is age?"], questionsLoading: true });
    expect(document.querySelector(".xp-pill")).toBeInTheDocument();
    expect(document.querySelector(".xp-pills-wrap .skel")).not.toBeInTheDocument();
  });

  it("omits the follow-up row entirely when not loading and there are no questions", () => {
    renderModal(undefined);
    expect(document.querySelector(".xp-pills-wrap")).not.toBeInTheDocument();
  });

  // --- follow-up pill: dock right + seed + wiggle, don't close --------------------

  describe("clicking a follow-up pill", () => {
    it("docks the modal right and seeds+wiggles the composer instead of closing", async () => {
      useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
      const onClose = vi.fn();
      renderModal(undefined, { questions: ["What is age?"], onClose });

      await userEvent.click(screen.getByRole("listitem", { name: /ask in chat: what is age/i }));

      // Modal stays open and docks; assistant-pane backdrop is cleared.
      expect(onClose).not.toHaveBeenCalled();
      expect(document.querySelector(".xp-modal-backdrop--docked")).toBeInTheDocument();
      expect(document.querySelector(".xp-modal--docked")).toBeInTheDocument();
      // Composer seeded and a wiggle requested.
      expect(useUiStore.getState().composerDraft).toBe("What is age?");
      expect(useUiStore.getState().composerWiggleNonce).toBe(1);
    });

    it("still closes via the × button while docked", async () => {
      const onClose = vi.fn();
      renderModal(undefined, { questions: ["What is age?"], onClose });

      await userEvent.click(screen.getByRole("listitem", { name: /ask in chat: what is age/i }));
      await userEvent.click(screen.getByRole("button", { name: /close/i }));

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("does not close on Escape or a backdrop click while docked", async () => {
      const onClose = vi.fn();
      renderModal(undefined, { questions: ["What is age?"], onClose });

      await userEvent.click(screen.getByRole("listitem", { name: /ask in chat: what is age/i }));

      await userEvent.keyboard("{Escape}");
      const backdrop = document.querySelector(".xp-modal-backdrop") as HTMLElement;
      await userEvent.click(backdrop);

      expect(onClose).not.toHaveBeenCalled();
    });
  });

  // --- default "Discuss with assistant" pill --------------------------------------

  describe('the "Discuss with assistant" pill', () => {
    const INTERPRETATION = "Probably the customer's age at contact time.";

    it("renders under the AI-interpretation block when a theorized narrative exists", () => {
      renderModal({ grounded: null, groundedSource: null, theorized: INTERPRETATION });
      const pill = screen.getByRole("button", {
        name: /discuss with assistant/i,
      });
      // Lives inside the interpretation block, not the generated-questions row.
      expect(document.querySelector(".xp-modal-theorized")).toContainElement(pill);
    });

    it("does not render when there is no AI interpretation", () => {
      renderModal({
        grounded: "The customer's age.",
        groundedSource: "values",
        theorized: "",
      });
      expect(
        screen.queryByRole("button", { name: /discuss with assistant/i }),
      ).not.toBeInTheDocument();
    });

    it("seeds the composer with the interpretation quoted, wiggles, and docks without closing", async () => {
      useUiStore.setState({ composerDraft: "", composerSeed: null, composerWiggleNonce: 0 });
      const onClose = vi.fn();
      renderModal(
        { grounded: null, groundedSource: null, theorized: INTERPRETATION },
        { onClose },
      );

      await userEvent.click(
        screen.getByRole("button", { name: /discuss with assistant/i }),
      );

      expect(useUiStore.getState().composerDraft).toBe(
        `Explain the AI Interpretation: "${INTERPRETATION}"\n\n` +
          "Can you expand on this? What does it mean in practical terms for my prediction?",
      );
      expect(useUiStore.getState().composerWiggleNonce).toBe(1);
      expect(document.querySelector(".xp-modal--docked")).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
