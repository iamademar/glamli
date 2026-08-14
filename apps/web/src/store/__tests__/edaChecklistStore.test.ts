/**
 * edaChecklistStore — per-dataset EDA check-off progress. markVisited must
 * transition (and emit) exactly once per (dataset, item); progress for one
 * dataset never touches another's (a new upload's card starts unchecked while
 * older cards keep their ticks).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useEdaChecklistStore } from "@/store/edaChecklistStore";

const emit = vi.fn();
vi.mock("@/lib/telemetryClient", () => ({
  emit: (...a: unknown[]) => emit(...a),
}));

beforeEach(() => {
  useEdaChecklistStore.getState().reset();
  emit.mockReset();
});

describe("edaChecklistStore", () => {
  it("markVisited transitions once and emits item_checked once", () => {
    const s = useEdaChecklistStore.getState();
    expect(s.markVisited("ds1", "contents")).toBe(true);
    expect(useEdaChecklistStore.getState().isDone("ds1", "contents")).toBe(true);
    // Second visit: no transition, no duplicate event.
    expect(useEdaChecklistStore.getState().markVisited("ds1", "contents")).toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      "eda_checklist.item_checked",
      { item: "contents", datasetId: "ds1" },
      { stage: "upload" },
    );
  });

  it("tracks datasets independently — a new upload starts unchecked", () => {
    useEdaChecklistStore.getState().markVisited("ds1", "contents");
    useEdaChecklistStore.getState().markVisited("ds1", "trust");
    // A second dataset has its own blank progress…
    expect(useEdaChecklistStore.getState().isDone("ds2", "contents")).toBe(false);
    useEdaChecklistStore.getState().markVisited("ds2", "contents");
    // …and the first dataset's ticks are untouched.
    expect(useEdaChecklistStore.getState().isDone("ds1", "trust")).toBe(true);
    expect(useEdaChecklistStore.getState().isDone("ds2", "trust")).toBe(false);
  });

  it("reset clears all progress", () => {
    useEdaChecklistStore.getState().markVisited("ds1", "fields");
    useEdaChecklistStore.getState().reset();
    expect(useEdaChecklistStore.getState().isDone("ds1", "fields")).toBe(false);
  });
});
