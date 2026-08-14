/**
 * One collapsible file slot, used for both the dataset and the notes role. The
 * closed row states what is held and its facts ("Using `bank-full.csv` as your
 * dataset · 45,211 rows · 17 columns · 4.4 MB"); expanding reveals the body (a
 * preview table or the notes text). Replace / Remove act on this slot's file.
 */
import type { ReactNode } from "react";

import { Icon } from "@/components/Icon";

interface Props {
  /** Tier-varied, from ROLE_NOUN: "as your data" / "as your column documentation". */
  roleLabel: string;
  chipName: string;
  meta: string;
  open: boolean;
  onToggle: () => void;
  onReplace: () => void;
  onRemove: () => void;
  bodyId: string;
  children: ReactNode;
}

export function FileSlot({
  roleLabel,
  chipName,
  meta,
  open,
  onToggle,
  onReplace,
  onRemove,
  bodyId,
  children,
}: Props) {
  return (
    <div className="upload-slot">
      <div className="upload-slot-head">
        <button
          className="upload-slot-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <span className={"chev" + (open ? " open" : "")} aria-hidden="true">
            <Icon name="chevron-down" size={13} />
          </span>
          <span className="upload-slot-copy">
            <span className="upload-slot-title">
              Using <strong>{chipName}</strong> {roleLabel}
            </span>
            <span className="upload-slot-meta">{meta}</span>
          </span>
        </button>
        <span className="upload-slot-actions">
          <button className="btn-link" onClick={onReplace}>
            Replace
          </button>
          <button className="btn-link danger" onClick={onRemove}>
            Remove
          </button>
        </span>
      </div>
      <div id={bodyId} className={"upload-slot-body" + (open ? " open" : "")}>
        {open && children}
      </div>
    </div>
  );
}
