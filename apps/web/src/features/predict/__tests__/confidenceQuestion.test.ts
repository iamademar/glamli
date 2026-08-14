/**
 * confidenceQuestion — the question the result card's confidence block seeds into the
 * chat composer.
 *
 * Split out from PredictStage.test.tsx because this is a pure function with no DOM: it
 * shouldn't pay that file's four api mocks and store-seeding setup cost.
 *
 * The block declares a question because without one every click inside it — the
 * confidence line, the bar, the track, the fill, the class labels — resolved to the whole
 * `.predict-result-card`, asking about the answer, the confidence, the split and the
 * evidence panels all at once.
 *
 * Unlike sheetQuestion this one may name the class labels. They ARE target-column values,
 * but the module contract permits class distribution as assistant context ("schema +
 * verified summary + class distribution, never raw rows"), and the backend already sends
 * these same labels to the LLM verbatim. The last test pins that nothing ELSE from the
 * participant's data can reach the string.
 */
import { describe, expect, it } from "vitest";

import { confidenceQuestion } from "@/features/predict/PredictStage";

describe("confidenceQuestion", () => {
  it("names both classes, both percentages and the target column", () => {
    const q = confidenceQuestion("churned", ["Yes", 0.82], ["No", 0.18]);
    expect(q).toContain("`Yes` with 82% confidence");
    expect(q).toContain("`No` with 18%");
    expect(q).toContain("for my `churned` column");
    expect(q).toContain("should I trust this prediction?");
  });

  it("quotes percentages the way the bar renders them, not raw proportions", () => {
    // The question sits next to the bar, so 0.82 must read as 82% or the two disagree on
    // screen. Rounded through the same `pct` helper the labels use.
    const q = confidenceQuestion("churned", ["Yes", 0.826], ["No", 0.174]);
    expect(q).toContain("83%");
    expect(q).toContain("17%");
    expect(q).not.toContain("0.82");
    expect(q).not.toContain("0.17");
  });

  it("drops the runner-up clause when there is only one class", () => {
    const q = confidenceQuestion("churned", ["Yes", 1], undefined);
    expect(q).toContain("`Yes` with 100% confidence");
    expect(q).not.toContain(" and `");
  });

  it("falls back to a confidence-only question when there is no distribution", () => {
    // A regression result has a confidence but no classes. The block still renders, so it
    // still has to be askable — hence a fallback rather than null.
    const q = confidenceQuestion("balance", undefined, undefined);
    expect(q).toContain("how confident it is");
    expect(q).toContain("for my `balance` column");
    expect(q).toContain("should I trust this prediction?");
    // No distribution means no class name anywhere.
    expect(q).not.toContain("with 0%");
  });

  it("survives an empty target name", () => {
    // targetName is `targetEntry?.name ?? ""` upstream, so "" is reachable.
    const q = confidenceQuestion("", ["Yes", 0.82], ["No", 0.18]);
    expect(q).toContain("`Yes` with 82% confidence");
    expect(q).not.toContain("for my `` column");
  });

  it("stays well inside the declared-question cap", () => {
    // Over MAX_DECLARED_ASK_CHARS (600) declaredQuestion() returns null and the block
    // would silently stop being askable — the exact bug this feature fixes.
    const q = confidenceQuestion("x".repeat(64), ["y".repeat(64), 0.82], ["z".repeat(64), 0.18]);
    expect(q.length).toBeLessThan(600);
  });

  it("carries no row values — only the class labels and the target column", () => {
    // The question is a function of (targetName, top, runner) alone, so no cell value from
    // the sheet or the dataset can arrive through it.
    const q = confidenceQuestion("churned", ["Yes", 0.82], ["No", 0.18]);
    for (const value of ["Month-to-month", "Two year", "contract_type", "1204", "41"]) {
      expect(q).not.toContain(value);
    }
  });
});
