/**
 * Point-and-ask: while ask-mode is on, clicking anything in the main panel seeds a
 * question about it into the composer instead of activating it.
 *
 * The click is intercepted on the CAPTURE phase and stopped, because most askable
 * things are themselves interactive — a stat tile is a `<button>` whose own handler
 * opens a modal. Without interception a single click would both ask a question and
 * activate the control.
 */
import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import { STAGES, stageFromPath } from "@/app/stages";
import { useUiStore } from "@/store/uiStore";

import { askQuestionFor, MAIN_PANEL_SELECTOR, pickAskTarget } from "./screenContext";

/** Marker class on the main panel; drives the `help` cursor + hover affordance. */
export const ASK_MODE_CLASS = "ask-mode";

export function useAskMode(onPicked?: (question: string) => void): void {
  const location = useLocation();
  const askMode = useUiStore((s) => s.askMode);
  const setAskMode = useUiStore((s) => s.setAskMode);
  const seedComposer = useUiStore((s) => s.seedComposer);

  useEffect(() => {
    if (!askMode) return;
    const panel = document.querySelector<HTMLElement>(MAIN_PANEL_SELECTOR);
    // Fails closed: no panel means no listener, so the toggle still arms and veils while
    // clicks do nothing. That is exactly how this broke unnoticed — see MAIN_PANEL_SELECTOR.
    if (!panel) return;

    panel.classList.add(ASK_MODE_CLASS);
    // Human stage label for the question's locator ("…on the Upload screen").
    const where = STAGES[stageFromPath(location.pathname) - 1]?.short ?? null;

    // Mouse-driven by nature: a capture-phase click listener only sees keyboard
    // activation on natively focusable targets, so the `p`/`li`/`h2`/`td`/`.card` entries
    // in ASK_TARGET_SELECTOR are already unreachable by keyboard. Closing that gap means
    // a keydown handler here resolving document.activeElement — a global fix, not a
    // per-element one; making individual blocks focusable just to be pickable would add
    // tab stops that do nothing while the mode is off.
    const onClick = (e: MouseEvent) => {
      const target = pickAskTarget(e.target as Element | null);
      // Not askable (empty, too big, or inside a raw-data table) — swallow nothing and
      // stay in ask-mode so a stray click isn't punished by silently exiting. An element
      // that declares its own question via data-ask-question is NOT this case: it comes
      // back as a target and takes the normal path below, so it is prevented, seeded,
      // disarmed and reported exactly like any other pick.
      if (!target) return;
      // Beat the element's own handler: a tile would otherwise also open its modal.
      e.preventDefault();
      e.stopPropagation();
      const question = askQuestionFor(target, where);
      seedComposer(question);
      setAskMode(false);
      onPicked?.(question);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAskMode(false);
    };

    panel.addEventListener("click", onClick, { capture: true });
    document.addEventListener("keydown", onKeyDown);
    return () => {
      panel.classList.remove(ASK_MODE_CLASS);
      panel.removeEventListener("click", onClick, { capture: true });
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [askMode, location.pathname, seedComposer, setAskMode, onPicked]);
}
