/**
 * A soft prompt shown inside the card when a role is still empty — either "add
 * the spreadsheet you want to learn from" (when no dataset is chosen yet) or "do
 * you have a README or notes file?" (offered once a dataset is held). The notes
 * variant carries a decline action so the user can dismiss it for the session.
 */
import type { ReactNode } from "react";

interface Props {
  heading: string;
  body?: ReactNode;
  /** Primary action button. */
  actionLabel: string;
  onAction: () => void;
  /** Secondary link — e.g. "or choose a whole folder" or "I don't have one". */
  secondaryLabel?: string;
  onSecondary?: () => void;
}

export function Ask({ heading, body, actionLabel, onAction, secondaryLabel, onSecondary }: Props) {
  return (
    <div className="upload-ask">
      <h4 className="upload-ask-heading">{heading}</h4>
      {body && <p className="upload-ask-body">{body}</p>}
      <div className="upload-ask-actions">
        <button className="btn btn-sm btn-primary" onClick={onAction}>
          {actionLabel}
        </button>
        {secondaryLabel && onSecondary && (
          <button className="btn-link" onClick={onSecondary}>
            {secondaryLabel}
          </button>
        )}
      </div>
    </div>
  );
}
