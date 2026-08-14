/**
 * Overview tab: Class Distribution (target file only) — ported from the
 * prototype's ClassDistribution. Renders the target column's class balance as
 * direct-labelled bars with a narration that names the resulting task + metric.
 */
import type { Fixture, PreviewRow } from "@/api/types";
import { extractCategoricalValues } from "@/mocks/preview";

import { Bars, type BarRow } from "./ChartBars";
import {
  categoricalCounts,
  coarseBins,
  fmtInt,
  numericStats,
  pct,
  type TargetCtx,
} from "./explore-stats";

interface ClassDistributionProps {
  fixture: Fixture;
  rows: PreviewRow[];
  targetCtx: TargetCtx;
}

export function ClassDistribution({ fixture, rows, targetCtx }: ClassDistributionProps) {
  const cols = fixture.columns;
  const ti = cols.findIndex((c) => c.name === targetCtx.targetColName);
  if (ti < 0) return null;
  const col = cols[ti];
  const values = rows.map((r) => r[ti]);

  let labels: string[];
  let counts: number[];
  let kind: "numeric" | "category";
  if (col.type === "numeric") {
    const stats = numericStats(values);
    if (!stats) return null;
    const cb = coarseBins(stats);
    labels = cb.labels;
    counts = cb.counts;
    kind = "numeric";
  } else {
    const vset = extractCategoricalValues(fixture, col.name);
    labels = vset.map(String);
    counts = categoricalCounts(values, vset);
    kind = "category";
  }

  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const order = counts.map((c, i): [number, number] => [c, i]).sort((a, b) => b[0] - a[0]);
  const topPct = pct(order[0][0], total);
  const secondPct = order.length > 1 ? pct(order[order.length - 1][0], total) : 0;

  let narration: string;
  if (kind === "numeric") {
    narration =
      "A continuous target — the system will treat this as a regression problem " +
      "and report mean absolute error rather than F1.";
  } else if (counts.length === 2 && topPct - secondPct <= 12) {
    narration =
      "Roughly an even split — " +
      topPct +
      "% " +
      labels[order[0][1]] +
      " vs " +
      secondPct +
      "% " +
      labels[order[order.length - 1][1]] +
      ". The system will treat this as a balanced classification problem and " +
      "report F1-score, which rewards getting both classes right.";
  } else if (counts.length === 2) {
    const minorL = labels[order[order.length - 1][1]];
    const majorL = labels[order[0][1]];
    narration =
      "Imbalanced — only " +
      secondPct +
      "% are " +
      minorL +
      ", the rest are " +
      majorL +
      ". The system will class-weight training so the rare class isn’t ignored " +
      "and will report F1-score, which penalises ignoring it.";
  } else {
    narration =
      counts.length +
      " classes. The system will treat this as multi-class classification " +
      "and report macro-F1, which gives equal weight to each class regardless of size.";
  }

  const barRows: BarRow[] = order.map(([c, i]) => ({
    label: labels[i],
    count: c,
    value: pct(c, total) + "% (" + fmtInt(c) + ")",
  }));

  return (
    <section className="xp-ov-block xp-ov-class">
      <h2 className="xp-ov-h2">
        {"Class Distribution · "}
        <span className="mono" style={{ color: "var(--accent-ink)" }}>
          {col.name}
        </span>
      </h2>
      <p className="xp-ov-narr">{narration}</p>
      <Bars rows={barRows} />
    </section>
  );
}
