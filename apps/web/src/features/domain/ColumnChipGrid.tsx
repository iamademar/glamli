/**
 * The "Columns to learn from" section: a grid of input-column chips with a count
 * label. Clicking a chip opens the detail modal (owned by DomainStage). Leakage
 * flags come from the agent proposal; the description tooltip comes from the notes.
 */
import { ColumnChip } from "./ColumnChip";
import type { DomainColumn } from "./columnTypes";

interface ColumnChipGridProps {
  label: string;
  inputCols: DomainColumn[];
  /**
   * Columns the model actually learns from (target and excluded columns already
   * removed) — the "N" of the "N of M" summary. Computed by DomainStage and shared
   * with the "Current setup" rail so the two counts can never disagree.
   */
  activeInputCount: number;
  /** Total column count (inputs + target) for the "N of M" summary. */
  totalCols: number;
  /** Plain names the agent flagged as possible leakage. */
  leakageCols: string[];
  /** Per-column notes keyed by composite key; joined for the chip tooltip. */
  assumptions: Record<string, string[]>;
  /** Composite keys the user excluded from the model — rendered de-emphasized. */
  excludedCols: string[];
  onOpen: (key: string) => void;
}

export function ColumnChipGrid({
  label,
  inputCols,
  activeInputCount,
  totalCols,
  leakageCols,
  assumptions,
  excludedCols,
  onOpen,
}: ColumnChipGridProps) {
  const descFor = (key: string) =>
    (assumptions[key] || []).filter((a) => a && a.trim()).join(" ");
  const excluded = new Set(excludedCols);
  return (
    <div>
      <div className="dom-col-section-label" style={{ marginBottom: 10 }}>
        {label} <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>
          · {activeInputCount} of {totalCols} columns
        </span>
      </div>
      <div className="dom-chip-grid" role="list" aria-label={label}>
        {inputCols.map((col) => (
          <ColumnChip
            key={col.key}
            col={col}
            leakage={leakageCols.includes(col.name)}
            excluded={excluded.has(col.key)}
            description={descFor(col.key)}
            onOpen={onOpen}
          />
        ))}
      </div>
    </div>
  );
}
