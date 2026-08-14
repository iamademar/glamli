/**
 * Stage 3 (Setup) left card — the "Experiment diagram" as a numbered vertical
 * pipeline (replaces the old SVG flow diagram). Clustering-only: file → input groups →
 * grouping → new column. The supervised branch instead renders ExperimentSettingsCard
 * (see the Setup design refresh).
 *
 * Interactivity is preserved: each column chip opens that column's feature explainer,
 * and the new-column step opens the group-column explainer. Presentational — all data
 * and click handlers come from props.
 */
import { useId } from "react";

import { Icon } from "@/components/Icon";

import type { SetupColumn, SetupTypeGroup } from "./columns";

interface SetupPipelineProps {
  /** Summary tiles for step 1 ("Your file"). */
  tiles: { value: string; label: string }[];
  /** Type-grouped inputs for step 2 ("Input column groups"). */
  typeGroups: SetupTypeGroup[];
  /** Status pill text, e.g. "16 inputs → add a group column". */
  statusPill: string;
  /** Row noun for the new-column step, e.g. "your customers". */
  rowNoun?: string;
  onChipClick: (col: SetupColumn) => void;
  onNewColumnClick: () => void;
}

/** A step wrapper: numbered bullet + heading + body, with the connector line behind. */
function Step({
  n,
  title,
  desc,
  children,
}: {
  n: number;
  title: string;
  desc: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="setup-step">
      <div className="setup-step-num">{n}</div>
      <div className="setup-step-main">
        <div className="setup-step-title">{title}</div>
        <p className="setup-step-desc">{desc}</p>
        {children}
      </div>
    </div>
  );
}

/** One expandable data-type card revealing its columns as clickable chips. */
function TypeCard({
  group,
  onChipClick,
}: {
  group: SetupTypeGroup;
  onChipClick: (col: SetupColumn) => void;
}) {
  const count = group.cols.length;
  return (
    <details className="setup-typecard">
      <summary>
        <span className="setup-typecard-head">
          <strong>{group.label}</strong>
          <span className="setup-typecard-desc">{group.description}</span>
        </span>
        <span className="setup-typecard-count">
          {count} column{count === 1 ? "" : "s"}
        </span>
      </summary>
      {count > 0 ? (
        <div className="setup-chips">
          {group.cols.map((c) => (
            <button
              key={c.key}
              type="button"
              className="pill mono setup-chip"
              onClick={() => onChipClick(c)}
              title={"What happens to " + c.name + "?"}
            >
              {c.name}
            </button>
          ))}
        </div>
      ) : (
        <div className="setup-chips setup-chips-empty">No columns of this type.</div>
      )}
    </details>
  );
}

export function SetupPipeline({
  tiles,
  typeGroups,
  statusPill,
  rowNoun,
  onChipClick,
  onNewColumnClick,
}: SetupPipelineProps) {
  const headingId = useId();

  return (
    <article className="setup-pipeline-card" aria-labelledby={headingId}>
      <div className="setup-pipeline-head">
        <div>
          <h2 id={headingId} className="setup-pipeline-title">
            Experiment diagram
          </h2>
          <p className="setup-pipeline-sub">
            GLAMLI groups similar columns together instead of drawing every column as a separate
            wire.
          </p>
        </div>
        <span className="setup-statuspill mono">{statusPill}</span>
      </div>

      <div className="setup-pipeline">
        {/* 1 — Your file */}
        <Step n={1} title="Your file" desc="GLAMLI found a tabular dataset for this experiment.">
          <div className="setup-tile-row">
            {tiles.map((t) => (
              <div key={t.label} className="setup-tile">
                <span className="setup-tile-num">{t.value}</span>
                <span className="setup-tile-label">{t.label}</span>
              </div>
            ))}
          </div>
        </Step>

        {/* 2 — Input column groups */}
        <Step
          n={2}
          title="Input column groups"
          desc="These are the columns GLAMLI will use as clues. Expand a group to inspect its columns."
        >
          <div className="setup-typecards">
            {typeGroups.map((g) => (
              <TypeCard key={g.type} group={g} onChipClick={onChipClick} />
            ))}
          </div>
        </Step>

        {/* 3 — Grouping (clustering) */}
        <Step
          n={3}
          title="Grouping"
          desc={`GLAMLI measures how similar rows are across every input, then sorts ${rowNoun ?? "your rows"} into groups.`}
        />

        {/* 4 — New column (clickable → group-column explainer) */}
        <div className="setup-step setup-step-clickable">
          <div className="setup-step-num">4</div>
          <button type="button" className="setup-step-main" onClick={onNewColumnClick}>
            <div className="setup-step-title">
              New column <Icon name="sparkle" size={13} />
            </div>
            <p className="setup-step-desc">
              A new group column is added to every row — no target column is needed.
            </p>
            <div className="setup-newcolumn">Groups {rowNoun ?? "your rows"} by similarity</div>
          </button>
        </div>
      </div>
    </article>
  );
}
