/**
 * Timing for the Domain predict-example animation.
 *
 * The example plays ONCE per selection: feature cells appear one by one (so the user
 * sees the inputs arriving), the target cell shows a loader, the prediction
 * resolves, and the finished row stays put. Motion is the point — something that animates
 * by itself reads as a demo, not a form the user must fill in — but a permanent loop
 * would then compete with the actual task, so it replays only when the user picks a
 * different task type or target (see ``replayKey``).
 *
 * A pure state machine over timers, kept out of the component so it can be unit-tested
 * with fake timers rather than by asserting on animation.
 */
import { useEffect, useState } from "react";

export type ExamplePhase = "filling" | "predicting" | "done";

export interface ExampleCycle {
  /** How many feature cells are revealed so far. */
  revealCount: number;
  phase: ExamplePhase;
}

/** Per-cell stagger while the inputs appear. */
export const FILL_STEP_MS = 260;
/** How long the loader shows before the value lands. */
export const PREDICT_MS = 1100;

/** True when the OS asks for reduced motion. Guarded: JSDOM has no matchMedia. */
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Drive the example for a row of ``cellCount`` feature cells.
 *
 * Runs once and settles on ``done``. ``replayKey`` is what the user selected (task type
 * + target column): change it and the sequence plays again from an empty row. Keying on
 * the selection rather than on ``cellCount`` matters — switching the target usually
 * leaves the column count identical, so a count-keyed effect would never replay.
 *
 * Under reduced motion the finished state is returned immediately and **no timer is
 * ever scheduled** — the example still communicates, it just doesn't move.
 */
export function useExampleCycle(cellCount: number, replayKey: string): ExampleCycle {
  const reduced = prefersReducedMotion();
  const [state, setState] = useState<ExampleCycle>(() =>
    reduced
      ? { revealCount: cellCount, phase: "done" }
      : { revealCount: 0, phase: "filling" },
  );

  useEffect(() => {
    if (reduced) {
      setState({ revealCount: cellCount, phase: "done" });
      return;
    }
    // A single chained timeout (never setInterval) so navigating away mid-cycle can't
    // leave a timer updating an unmounted component.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    const schedule = (next: ExampleCycle, delay: number): void => {
      timer = setTimeout(() => {
        if (cancelled) return;
        setState(next);
        step(next);
      }, delay);
    };

    const step = (current: ExampleCycle): void => {
      if (current.phase === "filling") {
        if (current.revealCount < cellCount) {
          schedule(
            { revealCount: current.revealCount + 1, phase: "filling" },
            FILL_STEP_MS,
          );
        } else {
          schedule({ revealCount: cellCount, phase: "predicting" }, FILL_STEP_MS);
        }
        return;
      }
      if (current.phase === "predicting") {
        schedule({ revealCount: cellCount, phase: "done" }, PREDICT_MS);
        return;
      }
      // done — the sequence ends here. No restart: the finished row stays put until the
      // user makes another selection (a new replayKey re-runs this effect).
    };

    // Play from an empty row on mount and on every new selection.
    const start: ExampleCycle = { revealCount: 0, phase: "filling" };
    setState(start);
    step(start);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [cellCount, reduced, replayKey]);

  return state;
}
