/**
 * PredictSheet tests: field derivation (buildPredictFields) and the sheet's rendering
 * contract — dropdowns over the real training domain for categoricals, number inputs for
 * numerics, the sticky target cell, the caution marker, and the focus-driven hint strip.
 *
 * Note the deliberate reversal from the form this replaced, which asserted that NO
 * `<select>` was rendered: at the time the only available value lists came from mock
 * fixtures, so a closed list would have misrepresented the domain. The values here come
 * from WEKA's own summary of the uploaded data, which is exactly the domain the trained
 * model accepts — so offering them is now the more honest control.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import type { AttributeSummary } from "@/api/datasets";
import {
  askQuestionFor,
  captureScreenContext,
  pickAskTarget,
} from "@/features/assistant/screenContext";
import { buildPredictFields, type PredictField } from "@/features/predict/usePredict";
import { PredictSheet, sheetQuestion } from "@/features/predict/PredictSheet";
import type { LeakageNote } from "@/features/predict/usePredictInfo";
import { useWorkflowStore } from "@/store/workflowStore";
import { resetStores, seedChurn } from "@/test/renderWithProviders";

const SUMMARIES: Record<string, AttributeSummary> = {
  contract_type: {
    name: "contract_type",
    type: "nominal",
    nominalCounts: { "Month-to-month": 60, "Two year": 40 },
  },
  tenure_months: {
    name: "tenure_months",
    type: "numeric",
    numeric: { min: 1, max: 72, mean: 32 },
  },
};

const VALUES: Record<string, string[]> = {
  contract_type: ["Month-to-month", "Two year"],
};

function renderSheet(
  fields: PredictField[],
  overrides: Partial<React.ComponentProps<typeof PredictSheet>> = {},
) {
  const onChange = vi.fn();
  const utils = render(
    <PredictSheet
      fields={fields}
      values={{}}
      onChange={onChange}
      targetName="churned"
      taskType="classification"
      predicted={null}
      stale={false}
      summaryFor={(name) => SUMMARIES[name]}
      valuesFor={(name) => VALUES[name] ?? []}
      descriptionFor={() => ""}
      leakageFor={() => null}
      {...overrides}
    />,
  );
  return { ...utils, onChange };
}

function fieldsFromStore(): PredictField[] {
  const state = useWorkflowStore.getState();
  const schema = {
    groups: [],
    sharedColumns: state.files[0].columns,
    parsedCount: 1,
  } as never;
  return buildPredictFields(schema, state.files, state.targetCol, state.excludedCols);
}

describe("buildPredictFields", () => {
  it("excludes the target and the columns dropped on /domain", () => {
    resetStores();
    seedChurn();
    const all = fieldsFromStore();
    expect(all.length).toBeGreaterThan(0);
    expect(all.some((f) => f.key === useWorkflowStore.getState().targetCol)).toBe(false);

    const dropped = all[0].key;
    useWorkflowStore.setState({ excludedCols: [dropped] });
    expect(fieldsFromStore().some((f) => f.key === dropped)).toBe(false);
    resetStores();
  });
});

describe("PredictSheet rendering", () => {
  it("offers the real training values as a dropdown for a categorical column", () => {
    const fields: PredictField[] = [
      {
        key: "f1:contract_type",
        name: "contract_type",
        type: "categorical",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    renderSheet(fields, { values: { "f1:contract_type": "Month-to-month" } });

    const select = screen.getByLabelText<HTMLSelectElement>("contract_type");
    expect(select.tagName).toBe("SELECT");
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      "Month-to-month",
      "Two year",
    ]);
    expect(select.value).toBe("Month-to-month");
  });

  it("keeps an out-of-domain stored value selectable rather than snapping the cell", () => {
    // A value from an older session may no longer be in the profile's value set.
    // Silently changing the participant's row would be worse than showing it.
    const fields: PredictField[] = [
      {
        key: "f1:contract_type",
        name: "contract_type",
        type: "categorical",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    renderSheet(fields, { values: { "f1:contract_type": "Legacy plan" } });

    const select = screen.getByLabelText<HTMLSelectElement>("contract_type");
    expect(select.value).toBe("Legacy plan");
    expect(Array.from(select.options).map((o) => o.value)).toContain("Legacy plan");
  });

  it("renders no row-number gutter", () => {
    // With exactly one row a gutter labels nothing, so it was dropped to give the
    // columns back its width. The hint strip's copy must not reference it either.
    const fields: PredictField[] = [
      {
        key: "f1:tenure_months",
        name: "tenure_months",
        type: "numeric",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    const { container } = renderSheet(fields);

    expect(container.querySelector(".predict-sheet-gutter")).toBeNull();
    expect(screen.queryByText("new")).not.toBeInTheDocument();
    expect(screen.getByText(/Click any cell to edit it/i)).toBeInTheDocument();
  });

  it("renders a number input for a numeric column and reports numeric edits", () => {
    const fields: PredictField[] = [
      {
        key: "f1:tenure_months",
        name: "tenure_months",
        type: "numeric",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    const { onChange } = renderSheet(fields, { values: { "f1:tenure_months": 32 } });

    const input = screen.getByLabelText<HTMLInputElement>("tenure_months");
    expect(input.tagName).toBe("INPUT");
    expect(input.type).toBe("number");

    fireEvent.change(input, { target: { value: "48" } });
    expect(onChange).toHaveBeenCalledWith("f1:tenure_months", 48);
  });

  it("shows the target column and its pending marker, then the answer", () => {
    const fields: PredictField[] = [
      {
        key: "f1:tenure_months",
        name: "tenure_months",
        type: "numeric",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    const { rerender } = renderSheet(fields);
    expect(screen.getByText("?", { selector: ".predict-y-pending" })).toBeInTheDocument();

    rerender(
      <PredictSheet
        fields={fields}
        values={{}}
        onChange={vi.fn()}
        targetName="churned"
        taskType="classification"
        predicted="Yes"
        stale
        summaryFor={(name) => SUMMARIES[name]}
        valuesFor={(name) => VALUES[name] ?? []}
        descriptionFor={() => ""}
        leakageFor={() => null}
      />,
    );
    const answer = screen.getByText("Yes", { selector: ".predict-y-answer" });
    expect(answer).toBeInTheDocument();
    // A stale answer is visibly demoted rather than left looking current.
    expect(answer.className).toContain("is-stale");
  });

  it("describes the focused cell in the hint strip using the real distribution", () => {
    const fields: PredictField[] = [
      {
        key: "f1:tenure_months",
        name: "tenure_months",
        type: "numeric",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    renderSheet(fields, { values: { "f1:tenure_months": 32 } });

    // Before focus the strip carries the instruction, not a column.
    expect(screen.getByText(/Click any cell to edit it/i)).toBeInTheDocument();

    fireEvent.focus(screen.getByLabelText("tenure_months"));
    expect(screen.getByText(/your data ranges 1–72, averaging 32/i)).toBeInTheDocument();
  });

  it("marks a leaking column and surfaces the reason on focus", () => {
    const leak: LeakageNote = {
      grounded: null,
      theorized: "Logged after the outcome is known.",
    };
    const fields: PredictField[] = [
      {
        key: "f1:support_tickets",
        name: "support_tickets",
        type: "numeric",
        sourceName: "churn.csv",
        sourceFile: undefined,
        isJoinKey: false,
      },
    ];
    renderSheet(fields, { leakageFor: () => leak });

    expect(
      screen.getByLabelText("support_tickets — possible target leakage"),
    ).toBeInTheDocument();

    // Focusing the cell surfaces the reason itself in the hint strip.
    fireEvent.focus(screen.getByLabelText("support_tickets"));
    expect(screen.getByText(/Logged after the outcome is known\./)).toBeInTheDocument();
  });
});

// --- the sheet is a form you can ask about -------------------------------------------
//
// The card declares its question via data-ask-question and is stripped from the scrape by
// data-no-chat-context. Both are required and orthogonal: the dropdowns carry the column's
// real nominal domain, the seeded cells the most-common value or mean, and the hint strip
// the observed distribution — so the declaration is composed from the task type and target
// column NAME alone. See sheetQuestion's privacy note and RAW_DATA_SELECTORS in
// features/assistant/screenContext.ts.
describe("PredictSheet — askable via Click-and-ask", () => {
  const CATEGORICAL: PredictField[] = [
    {
      key: "f1:contract_type",
      name: "contract_type",
      type: "categorical",
      sourceName: "churn.csv",
      sourceFile: undefined,
      isJoinKey: false,
    },
  ];

  /** The declared question on the rendered card, or null when it declares none. */
  const declared = () =>
    document.querySelector(".predict-sheet-card")?.getAttribute("data-ask-question") ?? null;

  it("declares the conceptual question for point-and-ask", () => {
    renderSheet(CATEGORICAL);
    // Compare against the builder rather than restating the copy, so the two can't drift.
    expect(declared()).toBe(sheetQuestion("classification", "churned"));
  });

  it("keeps the whole card out of the screen scrape", () => {
    // The orthogonal half: this is what keeps captureScreenContext stripping the subtree,
    // while data-ask-question lets the pick in.
    const { container } = renderSheet(CATEGORICAL);
    expect(
      container.querySelector(".predict-sheet-card")?.hasAttribute("data-no-chat-context"),
    ).toBe(true);
  });

  it("declares a question even when the task type is unknown", () => {
    // Paired with data-no-chat-context, a missing declaration would make the sheet both
    // unaskable and unreadable. There is no state where this card is a dead spot.
    renderSheet(CATEGORICAL, { taskType: null });
    expect(declared()).toBe(sheetQuestion(null, "churned"));
    expect(declared()).toContain("What is this form for");
  });

  it("asks about the form instead of pasting the column values", () => {
    // The regression this feature exists for, asserted at the boundary rather than on the
    // string: before the declaration, pickAskTarget resolved a cell click to the .card and
    // scraped it, seeding `What does "contract_type Month-to-month Two year …" mean?`.
    const { container } = renderSheet(CATEGORICAL);
    const card = container.querySelector(".predict-sheet-card")!;
    // Non-vacuous: the values really are rendered inside the card.
    expect(card.textContent).toContain("Month-to-month");

    const target = pickAskTarget(screen.getByLabelText("contract_type"))!;
    expect(target).toBe(card);
    const question = askQuestionFor(target, "Predict");
    expect(question).toBe(sheetQuestion("classification", "churned"));
    expect(question).not.toContain("Month-to-month");
    expect(question).not.toContain("Two year");
    expect(question).not.toContain("contract_type");
    // A declared question is returned verbatim — no quoting wrapper, no stage locator.
    expect(question).not.toContain("What does");
    expect(question).not.toContain("Predict screen");
  });

  it("keeps the sheet's values out of the screen-context scrape", () => {
    // The other half of the leak: these values reached the model on EVERY chat message
    // sent from /predict, not just on an ask-click.
    const { container } = renderSheet(CATEGORICAL);
    const panel = document.createElement("main");
    panel.className = "panel";
    panel.appendChild(container.querySelector(".predict-sheet-card")!.cloneNode(true));

    const text = captureScreenContext(panel);
    expect(text).not.toContain("Month-to-month");
    expect(text).not.toContain("Two year");
    expect(text).not.toContain("contract_type");
  });
});
