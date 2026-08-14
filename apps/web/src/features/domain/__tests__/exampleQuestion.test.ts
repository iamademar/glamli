/**
 * exampleQuestion — the conceptual question the Domain worked example seeds into the
 * chat composer.
 *
 * Split out from PredictPreview.test.tsx because this is a pure function with no DOM:
 * it shouldn't pay that file's matchMedia + profile-mock setup cost.
 *
 * The load-bearing property is what the question does NOT contain. The example table
 * draws a real sampled row from the participant's data, so the question is built from
 * the task type and the target COLUMN NAME only — never a cell value. That is what
 * discharges the declaring component's half of the data-ask-question contract, letting
 * the frame be askable without weakening the RAW_DATA_SELECTORS blocklist in
 * features/assistant/screenContext.ts.
 */
import { describe, expect, it } from "vitest";

import { exampleQuestion } from "../PredictPreview";

describe("exampleQuestion", () => {
  it("classification: names the target and describes the blank being filled", () => {
    const q = exampleQuestion("classification", "y");
    expect(q).toContain("`y` cell blank, then filled in");
    expect(q).toContain("how does it relate to predicting `y`");
  });

  it("regression: uses the same framing for a numeric target", () => {
    const q = exampleQuestion("regression", "balance");
    expect(q).toContain("`balance` cell blank, then filled in");
    expect(q).toContain("predicting `balance`");
  });

  it("clustering: asks about the discovered group column, not a prediction", () => {
    const q = exampleQuestion("clustering", null);
    expect(q).toMatch(/new `group` column/);
    expect(q).toMatch(/finding groups of similar rows/);
    // Clustering predicts nothing — the supervised framing must not leak in.
    expect(q).not.toContain("predicting");
  });

  it("clustering ignores a stale target name", () => {
    // The target select is hidden for clustering, but targetName can still hold a value
    // from a previous task choice. It must not reach the question.
    expect(exampleQuestion("clustering", "y")).toBe(exampleQuestion("clustering", null));
    expect(exampleQuestion("clustering", "y")).not.toContain("y`");
  });

  it("returns null when no example frame is on screen", () => {
    // Both frame-less states in PredictPreview: no task chosen at all, and a supervised
    // task with no target picked yet. Seeding a question about a picture the user can't
    // see would be incoherent.
    expect(exampleQuestion(null, null)).toBeNull();
    expect(exampleQuestion("classification", null)).toBeNull();
    expect(exampleQuestion("regression", null)).toBeNull();
  });

  it("carries no raw cell values — only the column name", () => {
    // The privacy contract, asserted on the function itself. Whatever the sampled row
    // holds, the question is a function of (taskType, targetName) alone, so there is no
    // input through which a value could arrive.
    const q = exampleQuestion("classification", "y")!;
    for (const cellValue of ["41", "teacher", "1204", "admin", "technician"]) {
      expect(q).not.toContain(cellValue);
    }
  });
});
