/**
 * Data Preview filter panel: rule building, mock-path filtering (client-side
 * evaluator), real-path filtering (POST /datasets/{id}/filter), and the swap
 * between the three preview sections and the Matching Rows section.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Fixture } from "@/api/types";
import type { DatasetFilterResult } from "@/api/datasets";
import { renderWithProviders, resetStores } from "@/test/renderWithProviders";

import { buildQualityModel } from "../explore-stats";
import { DataPreviewTab } from "../DataPreviewTab";

// A tiny deterministic fixture (a name buildQualityModel doesn't seed missing
// cells for, so the quality masks are all-false). The `note` column's preview
// cells are all empty, so its value dropdown has no options → free-text input.
const FIXTURE: Fixture = {
  name: "tiny.csv",
  size: "1 KB",
  rows: 4,
  cols: 3,
  blurb: "",
  columns: [
    { name: "age", type: "numeric" },
    { name: "job", type: "categorical" },
    { name: "note", type: "categorical" },
  ],
  preview: [
    [25, "admin.", ""],
    [40, "technician", ""],
    [60, "admin.", ""],
    [33, "services", ""],
  ],
};

function renderTab(datasetId?: string) {
  const rows = FIXTURE.preview;
  const quality = buildQualityModel(FIXTURE, rows);
  return renderWithProviders(
    <DataPreviewTab fixture={FIXTURE} rows={rows} quality={quality} datasetId={datasetId} />,
    { route: "/projects/p1/upload/explore" },
  );
}

beforeEach(() => {
  resetStores();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in test"))));
});
afterEach(() => {
  resetStores();
  vi.unstubAllGlobals();
});

describe("DataPreviewTab filter", () => {
  it("renders the panel and the sample preview section by default", () => {
    renderTab();
    expect(screen.getByText("Filter rows")).toBeInTheDocument();
    expect(
      screen.getByText("Up to 10 rows from the top of the file — what typical data looks like."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Matching Rows")).not.toBeInTheDocument();
    // Apply is disabled until the default rule has a value.
    expect(screen.getByRole("button", { name: "Apply filter" })).toBeDisabled();
  });

  it("mock path: applies a numeric rule and swaps in the Matching Rows section", async () => {
    const user = userEvent.setup();
    renderTab();

    await user.type(screen.getByLabelText("Value"), "33");
    await user.click(screen.getByRole("button", { name: "Apply filter" }));

    // Default operator for a numeric column is "at least" (gte): 40, 60, 33 match.
    await waitFor(
      () => expect(screen.getByText("3 of 4 rows match — showing all of them")).toBeInTheDocument(),
      { timeout: 3000 },
    );
    expect(screen.getByText("Matching Rows")).toBeInTheDocument();
    expect(
      screen.queryByText("Up to 10 rows from the top of the file — what typical data looks like."),
    ).not.toBeInTheDocument();

    // Clear all restores the sample section.
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(
      screen.getByText("Up to 10 rows from the top of the file — what typical data looks like."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Matching Rows")).not.toBeInTheDocument();
  });

  it("categorical columns switch operators and offer a value dropdown", async () => {
    const user = userEvent.setup();
    renderTab();

    await user.selectOptions(screen.getByLabelText("Column"), "job");
    // Operator list switched to the categorical set.
    const operatorSelect = screen.getByLabelText("Operator");
    expect(operatorSelect).toHaveValue("is");
    expect(screen.queryByRole("option", { name: "greater than" })).not.toBeInTheDocument();

    // Value dropdown lists the distinct preview values (mock fallback).
    const valueSelect = screen.getByLabelText("Value");
    expect(valueSelect.tagName).toBe("SELECT");
    await user.selectOptions(valueSelect, "admin.");
    await user.click(screen.getByRole("button", { name: "Apply filter" }));

    await waitFor(
      () => expect(screen.getByText("2 of 4 rows match — showing all of them")).toBeInTheDocument(),
      { timeout: 3000 },
    );
  });

  it("a missing-values operator needs no value input", async () => {
    const user = userEvent.setup();
    renderTab();

    await user.selectOptions(screen.getByLabelText("Operator"), "is_missing");
    expect(screen.queryByLabelText("Value")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply filter" }));

    // No cell is missing in the fixture → the empty state shows.
    await waitFor(
      () => expect(screen.getByText(/No rows match these rules/)).toBeInTheDocument(),
      { timeout: 3000 },
    );
  });

  it("real path: POSTs to the filter endpoint and renders its result", async () => {
    const result: DatasetFilterResult = {
      matchCount: 120,
      totalCount: 4000,
      sampled: true,
      columns: FIXTURE.columns,
      rows: [
        [37, "admin."],
        [45, null],
      ],
    };
    const fetchMock = vi.fn(
      () => new Response(JSON.stringify(result), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { container } = renderTab("dataset_001");

    await user.type(screen.getByLabelText("Value"), "30");
    await user.click(screen.getByRole("button", { name: "Apply filter" }));

    await waitFor(
      () =>
        expect(
          screen.getByText("120 of 4,000 rows match — showing 2 sampled matching rows"),
        ).toBeInTheDocument(),
      { timeout: 3000 },
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/datasets/dataset_001/filter");
    expect(JSON.parse(init.body as string)).toEqual({
      rules: [{ column: "age", operator: "gte", value: 30 }],
      mode: "all",
      limit: 50,
    });
    // A null cell renders as the missing em-dash (the legend has one too, so
    // look for the marked table cell specifically).
    const missCell = container.querySelector("td.xp-cell-miss");
    expect(missCell).not.toBeNull();
    expect(missCell!.textContent).toBe("—");
  });

  it("keeps Apply disabled while a free-text value contains a single quote", async () => {
    const user = userEvent.setup();
    renderTab();

    // `note` has no dropdown options → free-text input (mirrors the backend's
    // single-quote injection guard client-side).
    await user.selectOptions(screen.getByLabelText("Column"), "note");
    const valueInput = screen.getByLabelText("Value");
    expect(valueInput.tagName).toBe("INPUT");

    await user.type(valueInput, "o'brien");
    expect(screen.getByRole("button", { name: "Apply filter" })).toBeDisabled();

    await user.clear(valueInput);
    await user.type(valueInput, "obrien");
    expect(screen.getByRole("button", { name: "Apply filter" })).toBeEnabled();
  });
});
