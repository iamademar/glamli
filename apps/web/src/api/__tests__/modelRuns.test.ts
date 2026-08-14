/**
 * Run-progress reducer tests (plan 09, master §8 Stage 4). Locks the pure mapping
 * from a run's named status to each timeline step's display state — the logic that
 * replaces the mock timer. No DOM, no network.
 */
import { describe, expect, it } from "vitest";

import { isTerminal, RUN_STEPS, runStepState } from "../modelRuns";
import type { RunStatus } from "../types";

describe("runStepState", () => {
  it("marks the current step active, earlier steps done, later steps idle", () => {
    // While evaluating: validating/preparing/training are done, evaluating is active,
    // diagnostics/selecting are idle.
    expect(runStepState("evaluating", "validating")).toBe("done");
    expect(runStepState("evaluating", "training_candidates")).toBe("done");
    expect(runStepState("evaluating", "evaluating")).toBe("active");
    expect(runStepState("evaluating", "running_diagnostics")).toBe("idle");
    expect(runStepState("evaluating", "selecting_model")).toBe("idle");
  });

  it("queued leaves the first step idle (nothing has started yet)", () => {
    expect(runStepState("queued", "validating")).toBe("idle");
  });

  it("first working state makes its step active", () => {
    expect(runStepState("validating", "validating")).toBe("active");
  });

  it("completed marks every step done", () => {
    for (const step of RUN_STEPS) {
      expect(runStepState("completed", step.status)).toBe("done");
    }
  });

  it("failed and cancelled leave no step spinning", () => {
    for (const status of ["failed", "cancelled"] as RunStatus[]) {
      for (const step of RUN_STEPS) {
        expect(runStepState(status, step.status)).toBe("idle");
      }
    }
  });

  it("progresses through the steps in order", () => {
    // For each step, once the run is on it, all prior steps are done.
    const order = RUN_STEPS.map((s) => s.status);
    order.forEach((current, idx) => {
      order.slice(0, idx).forEach((prior) => {
        expect(runStepState(current, prior)).toBe("done");
      });
      expect(runStepState(current, current)).toBe("active");
    });
  });
});

describe("isTerminal", () => {
  it("is true only for terminal statuses", () => {
    expect(isTerminal("completed")).toBe(true);
    expect(isTerminal("failed")).toBe(true);
    expect(isTerminal("cancelled")).toBe(true);
    expect(isTerminal("evaluating")).toBe(false);
    expect(isTerminal("queued")).toBe(false);
  });
});
