/**
 * Shared modal shell for the stage explainer modals (the `.modal-*` design-system
 * classes). Closes on Esc and on backdrop mousedown. The header (title + close
 * button), body, optional suggest chips, and footer are composed by callers.
 */
import { type ReactNode, useEffect } from "react";

import { Icon } from "./Icon";

interface ModalProps {
  titleId: string;
  title: ReactNode;
  titleClassName?: string;
  /** Extra class(es) on the panel itself — e.g. a width modifier for a
   * content-heavy modal (see `.modal-panel--wide`). */
  panelClassName?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** When false, Esc/backdrop-click/the header close button are all disabled —
   * the modal can only close via whatever action `children`/`footer` provide
   * (e.g. answering a required question). Defaults to true. */
  dismissable?: boolean;
}

export function Modal({
  titleId,
  title,
  titleClassName,
  panelClassName,
  onClose,
  children,
  footer,
  dismissable = true,
}: ModalProps) {
  useEffect(() => {
    if (!dismissable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, dismissable]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (dismissable && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={"modal-panel" + (panelClassName ? " " + panelClassName : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <div className={"modal-title" + (titleClassName ? " " + titleClassName : "")} id={titleId}>
            {title}
          </div>
          {dismissable && (
            <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="Close">
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
        {children}
        {footer}
      </div>
    </div>
  );
}

/** "Try asking" suggestion chips used in several stage modals. */
export function ModalSuggest({
  prompts,
  onAsk,
  render,
}: {
  prompts: string[];
  onAsk: (text: string) => void;
  render?: (text: string) => ReactNode;
}) {
  if (!onAsk) return null;
  return (
    <div className="modal-suggest">
      <div className="modal-suggest-label">Try asking</div>
      <div className="modal-suggest-chips">
        {prompts.map((p, i) => (
          <button key={i} className="modal-suggest-chip" onClick={() => onAsk(p)}>
            {render ? render(p) : p}
          </button>
        ))}
      </div>
    </div>
  );
}
