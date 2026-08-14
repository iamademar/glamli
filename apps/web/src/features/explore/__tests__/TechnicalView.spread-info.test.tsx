/**
 * TechnicalView — the "Spread & outliers (box plots)" section's ⓘ affordance.
 * The plain-language box-plot / quartile / outlier explanation lives behind an
 * info-chip beside the heading (not as always-on prose), and opens a modal that
 * explains the glyph and the Min/Q1/Median/Q3/Max/Outliers table for a reader
 * who isn't comfortable with stats. Mirrors TechnicalView.info.test.tsx. The
 * fixture carries numeric columns so the section renders (numCols.length > 0).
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
  cols: 2,
  blurb: "",
  columns: [
    { name: "age", type: "numeric" },
    { name: "balance", type: "numeric" },
  ],
  preview: [
    [25, 100],
    [40, 250],
    [60, 900],
    [33, 50],
    [48, 400],
  ],
};

function renderView() {
  const targetCtx = resolveTarget(FIXTURE, "shared:balance");
  return renderWithProviders(
    <TechnicalView fixture={FIXTURE} rows={FIXTURE.preview} targetCtx={targetCtx} />,
    { route: "/projects/p1/upload/explore" },
  );
}

describe("TechnicalView spread & outliers info modal", () => {
  it("keeps the box-plot explanation out of the always-on view, behind an ⓘ", () => {
    renderView();
    // The section heading is visible; the explainer prose is not.
    expect(screen.getByText("Spread & outliers (box plots)")).toBeInTheDocument();
    expect(screen.queryByText(/middle half of your values/i)).not.toBeInTheDocument();
    // The ⓘ affordance sits by the heading.
    expect(
      screen.getByRole("button", { name: /how to read these box plots/i }),
    ).toBeInTheDocument();
  });

  it("opens a modal explaining the box plot and the table columns", async () => {
    const user = userEvent.setup();
    renderView();

    await user.click(screen.getByRole("button", { name: /how to read these box plots/i }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    // Explains the glyph in plain language.
    expect(within(dialog).getByText(/middle half of your values/i)).toBeInTheDocument();
    // Explains the quartile and outlier terms from the table.
    expect(within(dialog).getAllByText(/median/i).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/three-quarter marks/i)).toBeInTheDocument();
    expect(within(dialog).getAllByText(/outliers/i).length).toBeGreaterThan(0);
  });
});
