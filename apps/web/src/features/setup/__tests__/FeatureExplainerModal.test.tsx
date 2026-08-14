/**
 * FeatureExplainerModal (plan 08 follow-up): renders the LLM-generated explanation when
 * one is provided (grounded in real dataset values), and falls back to the static copy
 * when it isn't. The "TRY ASKING" chips render in both cases.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import type { FeatureExplanation } from "@/api/featureExplanations";
import { FeatureExplainerModal } from "@/features/setup/FeatureExplainerModal";
import type { SetupColumn } from "@/features/setup/columns";

const col: SetupColumn = {
  name: "education",
  type: "categorical",
  role: "normal",
  key: "f1:education",
  isJoinKey: false,
  sourceName: "bank-full.csv",
  sourceFileName: "bank-full.csv",
  prepNote: null,
};

const explanation: FeatureExplanation = {
  treatmentLabel: "One-hot encoded",
  explanation: "Education is a category, so the model turns it into true/false columns.",
  example: "primary, secondary, tertiary",
};

function renderModal(props: Partial<React.ComponentProps<typeof FeatureExplainerModal>> = {}) {
  return render(
    <FeatureExplainerModal
      col={col}
      colIndex={3}
      isTarget={false}
      targetName="y"
      inputNames={["age", "education"]}
      onAsk={vi.fn()}
      onClose={vi.fn()}
      {...props}
    />,
  );
}

describe("FeatureExplainerModal", () => {
  it("renders the LLM explanation with real-value example when provided", () => {
    renderModal({ explanation });

    expect(screen.getByText("One-hot encoded")).toBeInTheDocument();
    expect(screen.getByText(/turns it into true\/false columns/)).toBeInTheDocument();
    // Grounded in the REAL categories, never the mock telco placeholder.
    expect(screen.getByText(/primary, secondary, tertiary/)).toBeInTheDocument();
    expect(screen.queryByText(/Month-to-month/)).not.toBeInTheDocument();
    // TRY ASKING chips still render (they derive from the treatment kind).
    expect(screen.getByText(/TRY ASKING/i)).toBeInTheDocument();
  });

  it("falls back to the static copy when no explanation is provided", () => {
    renderModal({ explanation: null });

    // The static categorical branch renders its known phrase.
    expect(
      screen.getByText(/These categories don.t have a numeric meaning/),
    ).toBeInTheDocument();
    // Chips still render in the fallback path.
    expect(screen.getByText(/TRY ASKING/i)).toBeInTheDocument();
  });
});
