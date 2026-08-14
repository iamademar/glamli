/**
 * Stage 3 (Setup) review-sidebar shell — the sticky right rail shared by the
 * supervised (PlanSidebar) and clustering (ClusterSidebar) branches. It owns the
 * scrollable body slot and the pinned actions footer so the two advance buttons
 * never move between states. They stack full-width, primary first: "Continue" on top,
 * with the lower-intent ask-the-assistant button beneath it (its label is per-branch —
 * see askLabel; Setup's supervised rail names the experiment plan).
 *
 * The Continue button is the only advance path: it shows "Confirming…" and
 * disables while a confirm POST is in flight, and surfaces confirmError beneath.
 * Presentational — all state comes from props.
 */
import type { ReactNode } from "react";

import { Icon } from "@/components/Icon";

interface ReviewSidebarProps {
  children: ReactNode;
  confirming: boolean;
  confirmError: string | null;
  continueDisabled: boolean;
  continueTitle?: string;
  /** Overrides the default "Continue"/"Confirming…" label (e.g. Domain's "Continue to setup" /
   *  "Saving…"). Defaults to Setup's own confirm-and-continue copy when omitted. */
  continueLabel?: ReactNode;
  /** Overrides the default "Ask about this setup" label — e.g. Setup's supervised branch,
   *  whose rail is titled "Proposed experiment plan", names that instead. Defaults to the
   *  generic copy, which suits Domain and Setup's clustering branch ("grouping setup"). */
  askLabel?: ReactNode;
  /** Extra class appended to the outer card (e.g. Domain's accent-tinted "dom-rail-card"),
   *  so a caller can restyle the shell without forking it. */
  className?: string;
  onSomethingOff: () => void;
  onContinue: () => void;
}

export function ReviewSidebar({
  children,
  confirming,
  confirmError,
  continueDisabled,
  continueTitle,
  continueLabel,
  askLabel,
  className,
  onSomethingOff,
  onContinue,
}: ReviewSidebarProps) {
  return (
    <section className={className ? "setup-plan " + className : "setup-plan"}>
      <div className="setup-plan-scroll">{children}</div>

      <div className="setup-plan-actions">
        {/* Continue is first in the DOM, not just visually first: the markup order is the
            tab order, so the primary path is what a keyboard reaches first. */}
        <div className="setup-plan-buttons">
          <button
            className="btn btn-primary"
            onClick={onContinue}
            disabled={continueDisabled}
            title={continueTitle}
          >
            {continueLabel ??
              (confirming ? (
                "Confirming…"
              ) : (
                <>
                  Continue <Icon name="arrow-right" size={14} />
                </>
              ))}
          </button>
          <button className="btn" onClick={onSomethingOff}>
            {/* aria-hidden so the button announces as its askLabel alone, not a stray
                glyph. (The chat pills get the same ✦ from a ::before, which assistive tech
                ignores for free; a real element has to say so.) */}
            <span className="setup-plan-ask-mark" aria-hidden="true">
              ✦
            </span>{" "}
            {askLabel ?? "Ask about this setup"}
          </button>
        </div>
        {confirmError && <div className="setup-confirm-error">{confirmError}</div>}
      </div>
    </section>
  );
}
