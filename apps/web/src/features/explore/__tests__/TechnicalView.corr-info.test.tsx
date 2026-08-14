/**
 * TechnicalView — the "Correlation between numeric columns" section's ⓘ
 * affordance. The plain-language explanation of the heatmap (the −1…+1 scale,
 * the red/green colouring, how it answers "how are the fields connected?") lives
 * behind an info-chip beside the heading, and the old always-on yellow caveat
 * box has been folded into that modal's "caution" section — so it no longer
 * renders on the page. Mirrors TechnicalView.spread-info.test.tsx. The fixture
 * carries ≥2 numeric columns so the correlation section renders
 * (corrCols.length >= 2).
 */
import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Fixture } from "@/api/types";
import { renderWithProviders } from "@/test/renderWithProviders";

import { resolveTarget } from "../explore-stats";
import { TechnicalView } from "../TechnicalView";

const FIXTURE: Fixture = {
  name: "tiny.csv",
  size: "1 KB",
  rows: 5,
  cols: 3,
  blurb: "",
  columns: [
    { name: "age", type: "numeric" },
    { name: "balance", type: "numeric" },
    { name: "tenure", type: "numeric" },
  ],
  preview: [
    [25, 100, 1],
    [40, 250, 3],
    [60, 900, 8],
    [33, 50, 2],
    [48, 400, 5],
  ],
};

function renderView() {
  const targetCtx = resolveTarget(FIXTURE, "shared:balance");
  return renderWithProviders(
    <TechnicalView fixture={FIXTURE} rows={FIXTURE.preview} targetCtx={targetCtx} />,
    { route: "/projects/p1/upload/explore" },
  );
}

describe("TechnicalView correlation info modal", () => {
  it("renders the heading with an ⓘ and no longer shows the always-on caveat box", () => {
    renderView();
    expect(screen.getByText("Correlation between numeric columns")).toBeInTheDocument();
    // The old yellow caveat text is gone from the always-on view (moved into the modal).
    expect(screen.queryByText(/aren’t necessarily causing each other/i)).not.toBeInTheDocument();
    // The explainer prose is not on the page until the modal opens.
    expect(screen.queryByText(/move the same way/i)).not.toBeInTheDocument();
    // The ⓘ affordance sits by the heading.
    expect(screen.getByRole("button", { name: /how to read this grid/i })).toBeInTheDocument();
  });

  it("opens a modal explaining the scale, the colours, and the caution", async () => {
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole("button", { name: /how to read this grid/i }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    // Explains the −1…+1 scale.
    expect(within(dialog).getByText(/−1 to \+1/)).toBeInTheDocument();
    // Explains the colour coding.
    expect(within(dialog).getByText(/move the same way/i)).toBeInTheDocument();
    // Ties back to the "how are the fields connected?" checklist question.
    expect(within(dialog).getAllByText(/strongest candidate predictors/i).length).toBeGreaterThan(0);
    // Carries the moved correlation-vs-causation caution.
    expect(within(dialog).getByText(/doesn’t prove one/i)).toBeInTheDocument();
    // Names the chosen target column.
    expect(within(dialog).getAllByText("balance").length).toBeGreaterThan(0);
  });
});
