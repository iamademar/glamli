/**
 * sheetQuestion — the conceptual question the Predict sheet seeds into the chat composer.
 *
 * Split out from PredictSheet.test.tsx because this is a pure function with no DOM: it
 * shouldn't pay that file's render setup cost.
 *
 * The load-bearing property is what the question does NOT contain. The sheet renders the
 * participant's real data in three places — the dropdowns are the column's actual nominal
 * training domain, the seeded cells hold the most-common value or the numeric mean, and
 * the hint strip quotes the observed distribution — so the question is built from the task
 * type and the target COLUMN NAME only, never a value. That is what discharges the
 * declaring component's half of the data-ask-question contract, letting the card be
 * askable while `data-no-chat-context` keeps it out of the scrape.
 */
import { describe, expect, it } from "vitest";

import { sheetQuestion } from "@/features/predict/PredictSheet";

describe("sheetQuestion", () => {
  it("classification: names the target and asks what the form is for", () => {
    const q = sheetQuestion("classification", "churned");
    expect(q).toContain("predicts the `churned` cell");
    expect(q).toContain("What is this form for");
  });

  it("regression: estimates rather than predicts a numeric target", () => {
    const q = sheetQuestion("regression", "balance");
    expect(q).toContain("estimates the `balance` cell");
    expect(q).toContain("What is this form for");
  });

  it("clustering: asks which group the row falls into, not a prediction", () => {
    const q = sheetQuestion("clustering", null);
    expect(q).toMatch(/which group that row falls into/);
    // Clustering predicts nothing — the supervised framing must not leak in.
    expect(q).not.toContain("predicts");
    expect(q).not.toContain("estimates");
  });

  it("clustering ignores a stale target name", () => {
    // The target select is hidden for clustering, but targetCol can still hold a value
    // from a previous task choice. It must not reach the question.
    expect(sheetQuestion("clustering", "churned")).toBe(sheetQuestion("clustering", null));
    expect(sheetQuestion("clustering", "churned")).not.toContain("churned");
  });

  it("falls back to a generic question rather than null", () => {
    // The deliberate divergence from exampleQuestion, which returns null for states that
    // render no frame. This sheet is ALWAYS on screen, and the card carries
    // data-no-chat-context — so a null would leave the page's main element both unaskable
    // and unreadable. Dropping the target clause keeps it askable in every state.
    for (const q of [
      sheetQuestion(null, null),
      sheetQuestion(null, "churned"),
      sheetQuestion("classification", null),
      sheetQuestion("regression", null),
    ]) {
      expect(q).toContain("What is this form for");
      expect(q).toContain("fills in the remaining cell");
      // No column name means no backticked identifier at all.
      expect(q).not.toContain("`");
    }
  });

  it("stays well inside the declared-question cap", () => {
    // Over MAX_DECLARED_ASK_CHARS (600) declaredQuestion() returns null and the card would
    // silently stop being askable. Checked against the same 64-character column name that
    // constant's docblock uses as its stress case.
    expect(sheetQuestion("classification", "x".repeat(64)).length).toBeLessThan(600);
  });

  it("carries no values from the sheet — only the column name", () => {
    // The privacy contract, asserted on the function itself. Whatever the dropdowns, the
    // seeded cells or the hint strip hold, the question is a function of
    // (taskType, targetName) alone, so there is no input through which a value could
    // arrive.
    const q = sheetQuestion("classification", "churned");
    for (const value of ["Month-to-month", "Two year", "admin.", "blue-collar", "41", "1204"]) {
      expect(q).not.toContain(value);
    }
  });
});
