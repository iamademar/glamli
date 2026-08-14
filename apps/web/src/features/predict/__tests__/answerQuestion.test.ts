/**
 * answerQuestion — the question the result card's answer line seeds into the composer.
 *
 * Split out from PredictStage.test.tsx because this is a pure function with no DOM: it
 * shouldn't pay that file's four api mocks and store-seeding setup cost.
 *
 * The line declares a question because without one it matched nothing in
 * ASK_TARGET_SELECTOR and fell through to the whole `.predict-result-card` — so clicking
 * the headline answer scraped the confidence, the evidence-panel heading and the flip
 * hints along with it.
 */
import { describe, expect, it } from "vitest";

import { answerQuestion } from "@/features/predict/PredictStage";

describe("answerQuestion", () => {
  it("names the predicted class and the target column", () => {
    const q = answerQuestion("churned", "Yes");
    expect(q).toContain("predicted `Yes`");
    expect(q).toContain("for my `churned` column");
    expect(q).toContain("What does this answer actually mean");
  });

  it("handles a numeric prediction the same way", () => {
    // A regression result: predictedDisplay is String(predictedValue) upstream.
    const q = answerQuestion("balance", "42.5");
    expect(q).toContain("predicted `42.5`");
    expect(q).toContain("for my `balance` column");
  });

  it("survives a missing prediction or target name", () => {
    // predictedDisplay is null before the first predict, and targetName is
    // `targetEntry?.name ?? ""` upstream — both empty states are reachable.
    expect(answerQuestion("churned", null)).not.toContain("``");
    expect(answerQuestion("", "Yes")).not.toContain("for my `` column");
    expect(answerQuestion("", null)).toContain("What does this answer actually mean");
  });

  it("asks something different from the confidence block beside it", () => {
    // The two are separate targets precisely because they are separate questions; if the
    // copy ever converged there would be no point splitting them.
    const q = answerQuestion("churned", "Yes");
    expect(q).not.toContain("confidence");
    expect(q).not.toContain("trust this prediction");
  });

  it("stays well inside the declared-question cap", () => {
    // Over MAX_DECLARED_ASK_CHARS (600) declaredQuestion() returns null and the line would
    // silently fall back to scraping the whole card — the exact bug this fixes.
    expect(answerQuestion("x".repeat(64), "y".repeat(64)).length).toBeLessThan(600);
  });

  it("carries no row values — only the prediction and the target column", () => {
    // The question is a function of (targetName, predicted) alone. The predicted value is
    // the model's own output, never a cell read out of the participant's data.
    const q = answerQuestion("churned", "Yes");
    for (const value of ["Month-to-month", "Two year", "contract_type", "1204", "41"]) {
      expect(q).not.toContain(value);
    }
  });
});
