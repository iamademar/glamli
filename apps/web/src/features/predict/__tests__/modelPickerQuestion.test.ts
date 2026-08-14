/**
 * modelPickerQuestion — the conceptual question the "Predict with" picker seeds into the
 * chat composer.
 *
 * Split out from PredictStage.test.tsx because this is a pure function with no DOM: it
 * shouldn't pay that file's four api mocks and store-seeding setup cost.
 *
 * The picker declares a question because without one it is not merely badly-worded but
 * INERT: the field matches nothing in ASK_TARGET_SELECTOR and has no `.card` ancestor, so
 * a click resolved to null. Unlike sheetQuestion this one may name what it shows — the
 * option text is model metadata (a registry algorithm label, the baseline/best markers, a
 * metric score), not participant data. It still reaches for no dataset value, which the
 * last test pins.
 */
import { describe, expect, it } from "vitest";

import { modelPickerQuestion } from "@/features/predict/PredictStage";

describe("modelPickerQuestion", () => {
  it("names the selected model and asks what changing it does", () => {
    const q = modelPickerQuestion("Interpretable Tree");
    expect(q).toContain("I currently have `Interpretable Tree` selected.");
    expect(q).toContain("What does changing this model change about the prediction");
  });

  it("explains the markers the list actually shows", () => {
    // "best" and "baseline" are rendered onto the options themselves, so the question has
    // to use the same words to be about the thing on screen.
    const q = modelPickerQuestion("Baseline");
    expect(q).toContain("best");
    expect(q).toContain("baseline");
  });

  it("drops the selected clause when nothing is selected, rather than returning null", () => {
    // The picker only renders when there are candidates, so whenever it is on screen it
    // must be askable. Same reasoning as sheetQuestion's generic fallback.
    const q = modelPickerQuestion(null);
    expect(q).toContain("What does changing this model change about the prediction");
    expect(q).not.toContain("currently have");
    // No model name means no backticked identifier at all.
    expect(q).not.toContain("`");
  });

  it("stays well inside the declared-question cap", () => {
    // Over MAX_DECLARED_ASK_CHARS (600) declaredQuestion() returns null and the field
    // would silently go back to being inert — the exact bug this feature fixes.
    expect(modelPickerQuestion("x".repeat(64)).length).toBeLessThan(600);
  });

  it("carries no participant data — only the model label", () => {
    // The question is a function of the label alone, so there is no input through which a
    // dataset value or column name could arrive.
    const q = modelPickerQuestion("Interpretable Tree");
    for (const value of ["Month-to-month", "churned", "contract_type", "1204", "41"]) {
      expect(q).not.toContain(value);
    }
  });
});
