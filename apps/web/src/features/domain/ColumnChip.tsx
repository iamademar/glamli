/**
 * One input column as a clickable pill chip (chip-grid redesign). Shows the column
 * name in mono, a leakage warn dot when the Task Framing agent flagged it, and opens
 * the detail modal on click. The one-line description shows as a native title tooltip.
 */
import { Icon } from "@/components/Icon";

import type { DomainColumn } from "./columnTypes";

interface ColumnChipProps {
  col: DomainColumn;
  /** True if the agent flagged this column as possible target leakage. */
  leakage?: boolean;
  /** True if the user excluded this column from the model — rendered de-emphasized. */
  excluded?: boolean;
  /** The column's current note/description, shown as a hover tooltip. */
  description?: string;
  onOpen: (key: string) => void;
}

export function ColumnChip({ col, leakage, excluded, description, onOpen }: ColumnChipProps) {
  // The exclusion visual wins over the leakage tint: an excluded column isn't in the
  // model, so its leakage risk no longer matters.
  const className = "dom-chip" + (excluded ? " is-excluded" : leakage ? " is-warn" : "");
  const title = excluded
    ? "Excluded from the model" + (description ? " — " + description : "")
    : description || undefined;
  return (
    <button
      type="button"
      className={className}
      title={title}
      onClick={() => onOpen(col.key)}
    >
      {excluded ? (
        <span className="dom-chip-excluded" aria-label="Excluded from the model">
          <Icon name="x" size={13} />
        </span>
      ) : (
        leakage && (
          <span className="dom-chip-warn" aria-label="Possible target leakage">
            <Icon name="info" size={13} />
          </span>
        )
      )}
      {col.name}
    </button>
  );
}
