/**
 * One prose-first column card (Visualization tab / Column modal) — ported from
 * the prototype's ColumnCard. Narrate-first: a plain finding then a direct-labelled
 * bar chart. The card kind (id / yesno / numeric / category) drives the chip,
 * chart, and copy.
 *
 * Data source: for a real upload the caller passes the full-dataset attribute
 * `summary` (and `datasetId`), so the finding, categorical bars, and numeric
 * histogram all describe the WHOLE file — the numeric histogram is fetched from
 * WEKA (binned server-side). When no `summary` is given (mock fixtures) the
 * original preview-derived path runs unchanged.
 */
import type { ReactElement } from "react";

import { nominalValueShares, type AttributeSummary } from "@/api/datasets";
import type { Column, Fixture, PreviewRow } from "@/api/types";
import { extractCategoricalValues } from "@/mocks/preview";

import { Bars, type BarRow } from "./ChartBars";
import { useColumnHistogram } from "./useColumnHistogram";
import {
  binsToBarRows,
  categoricalCounts,
  categoricalFinding,
  classifyColumn,
  coarseBins,
  fmtInt,
  HICARD_LIMIT,
  numericFinding,
  numericStats,
  pct,
  rollupBars,
  statsFromSummary,
  yesNoFinding,
  type Finding,
  type PerColQuality,
  type QualityModel,
  type TargetCtx,
} from "./explore-stats";

// Category bars show the top few values, then a single summed "N more…" rollup row
// (see rollupBars) — keeps high-cardinality columns readable, per the modal redesign.
const CAT_TOP_N = 4;

interface ColumnCardProps {
  col: Column;
  colIndex: number;
  rows: PreviewRow[];
  fixture: Fixture;
  targetCtx: TargetCtx;
  quality: QualityModel;
  /** Full-dataset summary for this attribute (real uploads); enables whole-file stats. */
  summary?: AttributeSummary;
  /** Real dataset id — enables the full-dataset histogram fetch for numeric columns. */
  datasetId?: string;
}

export function ColumnCard({
  col,
  colIndex,
  rows,
  fixture,
  targetCtx,
  quality,
  summary,
  datasetId,
}: ColumnCardProps) {
  const values = rows.map((r) => r[colIndex]);
  const isTargetCol = targetCtx.targetColName === col.name;
  const qcol: PerColQuality | { missingCount: number; outlierCount: number } =
    quality.perCol[colIndex] || { missingCount: 0, outlierCount: 0 };

  // Distinct count + population: full-dataset when a summary is present, else preview.
  let distinctCount: number;
  if (summary?.distinct != null) {
    distinctCount = summary.distinct;
  } else if (col.type === "numeric") {
    distinctCount = new Set(values).size;
  } else {
    distinctCount = extractCategoricalValues(fixture, col.name).length;
  }
  const population = summary?.count ?? values.length;
  const klass = classifyColumn(col, colIndex, values, distinctCount, population);

  // Full-dataset histogram (numeric, real upload only) — fetched, binned by WEKA.
  const histogram = useColumnHistogram(
    datasetId,
    col.name,
    !!summary && klass.kind === "numeric",
  );

  // Set by the category branch that finds a rare value worth surfacing.
  let flagged = false;

  const renderHead = (): ReactElement => (
    <div className="xp-card-hd">
      <span className="xp-col-name">{col.name}</span>
      <span className={"xp-chip " + klass.chipClass}>{klass.chip}</span>
      {isTargetCol && <span className="xp-chip target">prediction target</span>}
      {qcol.missingCount > 0 && (
        <span className="xp-chip miss">{fmtInt(qcol.missingCount) + " missing"}</span>
      )}
      {qcol.outlierCount > 0 && (
        <span className="xp-chip outl">{fmtInt(qcol.outlierCount) + " outliers"}</span>
      )}
      {flagged && <span className="xp-chip flag">⚠ rare value</span>}
    </div>
  );

  // ID-like — no chart, just a one-liner.
  if (klass.kind === "id") {
    return (
      <div className="xp-card" id={"col-" + col.name}>
        {renderHead()}
        <div className="xp-finding">Looks like a unique label for each row.</div>
        <p className="xp-idnote">
          The system won&apos;t use this to predict — it&apos;s just an identifier.
        </p>
      </div>
    );
  }

  let finding: Finding | null = null;
  let barRows: BarRow[] = [];
  let barsPending = false; // true while a numeric histogram is still loading

  if (klass.kind === "numeric") {
    // Full-dataset stats from the summary when present, else preview-derived.
    const stats = summary ? statsFromSummary(summary) : numericStats(values);
    if (stats) {
      stats.label = col.name;
      if (summary) {
        // Histogram bars come from the fetched full-dataset binning. While it is in
        // flight, show a placeholder; on error, keep the finding but note no chart.
        if (histogram.data) {
          barRows = binsToBarRows(histogram.data.bins);
        } else if (histogram.isLoading) {
          barsPending = true;
        }
      } else {
        const { counts, labels } = coarseBins(stats);
        barRows = counts.map((c, i) => ({
          label: labels[i],
          count: c,
          value: c.toLocaleString(),
        }));
      }
      finding = numericFinding(stats);
    }
  } else if (klass.kind === "yesno") {
    if (summary) {
      const shares = nominalValueShares(summary);
      const vset = shares.map((s) => s.value);
      const counts = shares.map((s) => s.count);
      const total = counts.reduce((a, b) => a + b, 0);
      finding = yesNoFinding(vset, counts, total);
      barRows = shares.map((s) => ({
        label: s.value,
        count: s.count,
        value: fmtInt(s.count),
      }));
    } else {
      const vset = extractCategoricalValues(fixture, col.name);
      const counts = categoricalCounts(values, vset);
      const total = values.length;
      finding = yesNoFinding(vset, counts, total);
      barRows = vset.map((v, i) => ({
        label: String(v),
        count: counts[i],
        value: fmtInt(counts[i]),
      }));
    }
  } else if (summary) {
    // category — full-dataset shares from the summary's nominalCounts.
    if (distinctCount > HICARD_LIMIT) {
      return (
        <div className="xp-card" id={"col-" + col.name}>
          {renderHead()}
          <div className="xp-finding">
            {fmtInt(distinctCount) + " different values — too many to chart cleanly."}
          </div>
          <p className="xp-idnote">The system will group rare ones together before training.</p>
        </div>
      );
    }
    const shares = nominalValueShares(summary);
    const vset = shares.map((s) => s.value);
    const counts = shares.map((s) => s.count);
    const total = counts.reduce((a, b) => a + b, 0);
    finding = categoricalFinding(vset, counts, total);
    barRows = rollupBars(
      shares.map((s) => ({
        label: s.value,
        count: s.count,
        value: pct(s.count, total) + "%",
      })),
      CAT_TOP_N,
      total,
    );
  } else {
    // category — preview-derived (mock fixtures), including the plan_tier demo case.
    const vset = extractCategoricalValues(fixture, col.name);
    if (vset.length > HICARD_LIMIT) {
      return (
        <div className="xp-card" id={"col-" + col.name}>
          {renderHead()}
          <div className="xp-finding">
            {fmtInt(vset.length) + " different values — too many to chart cleanly."}
          </div>
          <p className="xp-idnote">The system will group rare ones together before training.</p>
        </div>
      );
    }
    const total = values.length;
    let catSet = vset;
    let counts = categoricalCounts(values, vset);
    if (col.name === "plan_tier" && !vset.includes("Professional")) {
      catSet = vset.concat(["Professional"]);
      const share: Record<string, number> = { Standard: 0.34, Premium: 0.18, Basic: 0.47 };
      const proCount = Math.max(1, Math.round(total * 0.01));
      const rest = total - proCount;
      counts = vset.map((v) => Math.round(rest * (share[v] != null ? share[v] : 0)));
      const basicI = vset.indexOf("Basic");
      const drift = total - proCount - counts.reduce((a, b) => a + b, 0);
      if (basicI >= 0) counts[basicI] += drift;
      counts = counts.concat([proCount]);
      flagged = true;
    }
    finding = categoricalFinding(catSet, counts, total);
    // Preview counts aren't pre-ranked (they follow catSet order); sort desc so the
    // rollup sums the *smallest* tail, matching the summary path's ranked shares.
    const sorted = catSet
      .map((v, i) => ({ label: String(v), count: counts[i] }))
      .sort((a, b) => b.count - a.count);
    barRows = rollupBars(
      sorted.map((s) => ({
        label: s.label,
        count: s.count,
        value: pct(s.count, total) + "%",
      })),
      CAT_TOP_N,
      total,
    );
  }

  return (
    <div className={"xp-card" + (flagged ? " flagged" : "")} id={"col-" + col.name}>
      {renderHead()}
      {finding && (
        <div className="xp-finding">
          {finding.lead}
          <strong>{finding.strong}</strong>
          {finding.tail}
          {finding.accent && <span className="xp-accent">{finding.accent}</span>}
        </div>
      )}
      {barsPending ? (
        <div className="explore-note">Loading the full-dataset distribution…</div>
      ) : barRows.length > 0 ? (
        <Bars rows={barRows} />
      ) : (
        <div className="explore-note">No chartable values.</div>
      )}
    </div>
  );
}
