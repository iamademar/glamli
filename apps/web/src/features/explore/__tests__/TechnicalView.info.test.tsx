/**
 * TechnicalView — the treatment table's ⓘ affordance. The dense "how to read
 * this table" copy lives behind an info-chip beside the heading (not as an
 * always-on subheader), and opens a plain-language modal that also explains how
 * the table feeds the "how are the fields connected?" checklist question. The
 * modal names the real target column when one was chosen, and falls back to
 * "your result" otherwise.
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
  rows: 4,
  cols: 3,
  blurb: "",
  columns: [
    { name: "age", type: "numeric" },
    { name: "balance", type: "numeric" },
    { name: "subscribed", type: "boolean" },
  ],
  preview: [
    [25, 100, "yes"],
    [40, 250, "no"],
    [60, 900, "yes"],
    [33, 50, "no"],
  ],
};

function renderView(targetKey: string | null) {
  const targetCtx = resolveTarget(FIXTURE, targetKey);
  return renderWithProviders(
    <TechnicalView fixture={FIXTURE} rows={FIXTURE.preview} targetCtx={targetCtx} />,
    { route: "/projects/p1/upload/explore" },
  );
}

describe("TechnicalView treatment-table info modal", () => {
  it("keeps the dense explanation out of the always-on view, behind an ⓘ", () => {
    renderView("shared:subscribed");
    // The heading is always visible; the explainer prose is not.
    expect(screen.getByText("Columns & how the system will treat them")).toBeInTheDocument();
    expect(screen.queryByText(/rise and fall together/i)).not.toBeInTheDocument();
    // The ⓘ affordance is present next to the heading.
    expect(screen.getByRole("button", { name: /how to read this table/i })).toBeInTheDocument();
  });

  it("opens a modal that explains the columns and names the chosen target", async () => {
    const user = userEvent.setup();
    renderView("shared:subscribed");

    await user.click(screen.getByRole("button", { name: /how to read this table/i }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    // Explains both column labels in plain language (they also appear as table
    // headers, so scope the lookup to the dialog).
    expect(within(dialog).getByText(/Detected type/)).toBeInTheDocument();
    expect(within(dialog).getByText(/How it’s used/)).toBeInTheDocument();
    // Ties back to the "how are the fields connected?" checklist question.
    expect(screen.getByText(/rise and fall together/i)).toBeInTheDocument();
    expect(screen.getByText(/strongest predictors/i)).toBeInTheDocument();
    // Names the real target column that was chosen.
    expect(screen.getAllByText("subscribed").length).toBeGreaterThan(0);
  });

  it("falls back to generic wording when no target is chosen", async () => {
    const user = userEvent.setup();
    renderView(null);

    await user.click(screen.getByRole("button", { name: /how to read this table/i }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getAllByText(/your result/i).length).toBeGreaterThan(0);
  });
});
