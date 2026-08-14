/**
 * Lightweight modal shell for the Explore feature — ported from the prototype's
 * ModalShell. Esc + backdrop close, body overflow lock. Uses the `.xp-modal-*`
 * classes (distinct from the shared Modal's `.modal-*` classes) so the
 * design-system CSS renders it faithfully.
 *
 * Two layouts. By default the panel scrolls as one block with a floating `×` in the
 * corner (ColumnModal, TileModal). Passing a `title` switches to the *framed* layout —
 * a pinned `.modal-header` bar and optional `footer`, with only the body scrolling —
 * which matches the /setup editor modals and is what the Domain column modal uses.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { Icon } from "@/components/Icon";

/**
 * Lets content nested inside an ExploreModal (the ChatPills follow-up row) ask the modal to
 * "dock" — slide to the right and clear its backdrop off the assistant pane — without
 * threading a prop through every modal body (ColumnModal, TileModal). `dock` is null when
 * ChatPills is rendered outside a modal (none of the current callers do, but keep it safe).
 */
const ExploreModalDockContext = createContext<(() => void) | null>(null);

/** Returns the enclosing ExploreModal's dock() callback, or null if there is none. */
export function useExploreModalDock(): (() => void) | null {
  return useContext(ExploreModalDockContext);
}

interface ExploreModalProps {
  onClose: () => void;
  ariaLabel: string;
  children: ReactNode;
  /** Render at the wider `.xp-modal--wide` size (content-heavy modals, e.g. Column). */
  wide?: boolean;
  /**
   * Render at the widest `.xp-modal--xwide` size, on top of `--wide`. For modals carrying a
   * full-width chart (the Domain column modal's distribution strip), where the extra width
   * is what makes the bars readable.
   */
  xwide?: boolean;
  /**
   * Render a framed `.modal-header` bar (title left, ghost close button right) instead of
   * the floating `×`, matching the /setup editor modals. Opting in also switches the panel
   * to a flex column with a scrolling body, so the header and `footer` stay pinned while
   * the content scrolls. Callers that pass no title keep the original floating-close
   * layout untouched (ColumnModal, TileModal).
   */
  title?: ReactNode;
  /** Action bar rendered after the content — pair with `title` for the framed layout. */
  footer?: ReactNode;
}

export function ExploreModal({
  onClose,
  ariaLabel,
  children,
  wide,
  xwide,
  title,
  footer,
}: ExploreModalProps) {
  // Once a follow-up pill docks the modal to the right (assistant pane exposed), the × button
  // is the only way out: Esc and backdrop clicks are disabled so the seeded composer stays put.
  const [docked, setDocked] = useState(false);
  // A title opts into the framed layout; the footer alone would have nothing to pin against.
  const framed = title !== undefined;

  useEffect(() => {
    // While docked, don't register Esc-to-close at all.
    if (docked) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = prev;
      };
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, docked]);

  return (
    <div
      className={"xp-modal-backdrop" + (docked ? " xp-modal-backdrop--docked" : "")}
      role="presentation"
      onClick={docked ? undefined : onClose}
    >
      <div
        className={
          "xp-modal" +
          (wide || xwide ? " xp-modal--wide" : "") +
          (xwide ? " xp-modal--xwide" : "") +
          (framed ? " xp-modal--framed" : "") +
          (docked ? " xp-modal--docked" : "")
        }
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onClick={(e) => e.stopPropagation()}
      >
        {/* The provider wraps the header and footer as well as the body: a pill in either
            (or in `children`) must be able to dock the modal rather than close it. */}
        <ExploreModalDockContext.Provider value={() => setDocked(true)}>
          {framed ? (
            <>
              {/* Reuses the shared `.modal-*` bars so this and the /setup modals can't drift. */}
              <div className="modal-header">
                <div className="modal-title">{title}</div>
                <button
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={onClose}
                  aria-label="Close"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              <div className="xp-modal-scroll">{children}</div>
              {footer}
            </>
          ) : (
            <>
              <button className="xp-modal-close" onClick={onClose} aria-label="Close">
                ×
              </button>
              {children}
            </>
          )}
        </ExploreModalDockContext.Provider>
      </div>
    </div>
  );
}
