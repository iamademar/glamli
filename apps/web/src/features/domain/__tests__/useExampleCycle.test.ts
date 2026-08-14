/**
 * The Domain example state machine — plays once per selection, never on a loop. Tested
 * with fake timers rather than by asserting on animation: the phases, the replay
 * trigger, and the cleanup are the parts that can break.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import {
  FILL_STEP_MS,
  PREDICT_MS,
  useExampleCycle,
} from "../useExampleCycle";

/** JSDOM has no matchMedia; install one that reports the given preference. */
function stubMatchMedia(reduced: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: reduced,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useExampleCycle", () => {
  it("reveals the feature cells one at a time", () => {
    const { result } = renderHook(() => useExampleCycle(3, "classification:y"));
    expect(result.current).toEqual({ revealCount: 0, phase: "filling" });

    act(() => void vi.advanceTimersByTime(FILL_STEP_MS));
    expect(result.current.revealCount).toBe(1);

    act(() => void vi.advanceTimersByTime(FILL_STEP_MS));
    expect(result.current.revealCount).toBe(2);

    act(() => void vi.advanceTimersByTime(FILL_STEP_MS));
    expect(result.current).toEqual({ revealCount: 3, phase: "filling" });
  });

  it("shows the predicting loader once every cell is in, then resolves", () => {
    const { result } = renderHook(() => useExampleCycle(2, "classification:y"));

    // Fill both cells, then one more step moves to the loader.
    act(() => void vi.advanceTimersByTime(FILL_STEP_MS * 3));
    expect(result.current.phase).toBe("predicting");
    expect(result.current.revealCount).toBe(2);

    act(() => void vi.advanceTimersByTime(PREDICT_MS));
    expect(result.current).toEqual({ revealCount: 2, phase: "done" });
  });

  it("settles on done and stays there — it does not loop", () => {
    const { result } = renderHook(() => useExampleCycle(2, "classification:y"));

    act(() => void vi.advanceTimersByTime(FILL_STEP_MS * 3 + PREDICT_MS));
    expect(result.current).toEqual({ revealCount: 2, phase: "done" });

    // Nothing is left scheduled — the strongest proof the loop is gone.
    expect(vi.getTimerCount()).toBe(0);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(result.current).toEqual({ revealCount: 2, phase: "done" });
  });

  it("replays when the user picks a different target", () => {
    // Regression guard: switching the target usually leaves the COLUMN COUNT identical,
    // so a count-keyed effect would silently never replay. The key is the selection.
    const { result, rerender } = renderHook(
      ({ key }) => useExampleCycle(3, key),
      { initialProps: { key: "classification:y" } },
    );
    act(() => void vi.advanceTimersByTime(FILL_STEP_MS * 4 + PREDICT_MS));
    expect(result.current.phase).toBe("done");

    rerender({ key: "classification:job" }); // same cellCount, different target
    expect(result.current).toEqual({ revealCount: 0, phase: "filling" });
  });

  it("does not replay when nothing the user chose has changed", () => {
    // Unrelated re-renders (profile query resolving, a note edited) must leave the
    // settled row alone.
    const { result, rerender } = renderHook(
      ({ key }) => useExampleCycle(2, key),
      { initialProps: { key: "classification:y" } },
    );
    act(() => void vi.advanceTimersByTime(FILL_STEP_MS * 3 + PREDICT_MS));
    expect(result.current.phase).toBe("done");

    rerender({ key: "classification:y" });
    expect(result.current).toEqual({ revealCount: 2, phase: "done" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears its timer on unmount", () => {
    const { result, unmount } = renderHook(() => useExampleCycle(3, "classification:y"));
    const before = result.current;

    unmount();
    // Nothing further may fire — a stray timer would update an unmounted component.
    act(() => void vi.advanceTimersByTime(FILL_STEP_MS * 10 + PREDICT_MS));
    expect(result.current).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("restarts when the row shape changes", () => {
    const { result, rerender } = renderHook(({ n }) => useExampleCycle(n, "classification:y"), {
      initialProps: { n: 3 },
    });
    act(() => void vi.advanceTimersByTime(FILL_STEP_MS * 2));
    expect(result.current.revealCount).toBe(2);

    rerender({ n: 5 });
    expect(result.current).toEqual({ revealCount: 0, phase: "filling" });
  });

  it("shows the finished row and schedules nothing under reduced motion", () => {
    stubMatchMedia(true);
    const { result } = renderHook(() => useExampleCycle(4, "classification:y"));

    expect(result.current).toEqual({ revealCount: 4, phase: "done" });
    // The example still communicates; it just never moves.
    expect(vi.getTimerCount()).toBe(0);

    act(() => void vi.advanceTimersByTime(10_000));
    expect(result.current).toEqual({ revealCount: 4, phase: "done" });
  });
});
