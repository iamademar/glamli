/**
 * Visualization tab — prose-first per-column cards (with per-card missing /
 * outliers chips) and the target-file Class Distribution. Composes the
 * prototype's SummaryBlock + ColumnCard + ClassDistribution per the v2 spec
 * (§1.1: narrate first). The Technical view lives in its own Explore tab.
 */
import type { AttributeSummary } from "@/api/datasets";
import type { Fixture, PreviewRow } from "@/api/types";

import { ClassDistribution } from "./ClassDistribution";
import { ColumnCard } from "./ColumnCard";
import type { QualityModel, TargetCtx } from "./explore-stats";

// ── Dataset summary block (Visualization tab header) ─────────────────
interface SummaryBlockProps {
  fixture: Fixture;
}

export function SummaryBlock({ fixture }: SummaryBlockProps) {
  const cols = fixture.columns;
  let numeric = 0;
  let categorical = 0;
  let idLike = 0;
  let boolean = 0;
  cols.forEach((c, i) => {
    const looksId = i === 0 && /(^|_)id$/i.test(c.name);
    if (looksId) {
      idLike++;
      return;
    }
    if (c.type === "numeric") numeric++;
    else if (c.type === "boolean") boolean++;
    else categorical++;
  });
  const typeParts: string[] = [];
  if (numeric) typeParts.push(numeric + " numeric");
  if (categorical) typeParts.push(categorical + " categorical");
  if (boolean) typeParts.push(boolean + " yes/no");
  if (idLike) typeParts.push("1 looks like an ID");

  return (
    <div className="xp-summary">
      <div className="xp-summary-title">{fixture.name}</div>
      <p>{fixture.rows.toLocaleString() + " rows · " + cols.length + " columns."}</p>
      <p>{typeParts.join(", ") + "."}</p>
    </div>
  );
}

interface VisualizationTabProps {
  fixture: Fixture;
  rows: PreviewRow[];
  quality: QualityModel;
  targetCtx: TargetCtx;
  /** Full-dataset per-attribute summary (real uploads); enables whole-file cards. */
  summary?: AttributeSummary[];
  /** Real dataset id — enables the full-dataset histogram fetch per numeric column. */
  datasetId?: string;
}

export function VisualizationTab({
  fixture,
  rows,
  quality,
  targetCtx,
  summary,
  datasetId,
}: VisualizationTabProps) {
  const cols = fixture.columns;
  const summaryByName = new Map((summary ?? []).map((a) => [a.name, a]));
  return (
    <div role="tabpanel" className="xp-tabpanel">
      <SummaryBlock fixture={fixture} />
      {targetCtx.resolvable && (
        <ClassDistribution fixture={fixture} rows={rows} targetCtx={targetCtx} />
      )}
      {cols.map((c, ci) => (
        <ColumnCard
          key={c.name}
          col={c}
          colIndex={ci}
          rows={rows}
          fixture={fixture}
          targetCtx={targetCtx}
          quality={quality}
          summary={summaryByName.get(c.name)}
          datasetId={datasetId}
        />
      ))}
    </div>
  );
}
