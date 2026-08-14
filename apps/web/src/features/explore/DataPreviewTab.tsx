/**
 * Data Preview tab — ported from the prototype's DataPreviewTab. A capped
 * Sample section, a one-time em-dash legend, and a bottom toolbar linking to
 * the full row viewer. A WEKA-powered filter panel sits on top: while a filter
 * is applied, the Sample section is replaced by a single "Matching rows"
 * section.
 *
 * The prototype decorated each row array with a `__rowNum` property; here we
 * carry the original row index in a typed wrapper instead of mutating arrays.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import type { DatasetFilterResult, FilteredCell } from "@/api/datasets";
import type { Column, Fixture, PreviewRow } from "@/api/types";
import { extractCategoricalValues } from "@/mocks/preview";
import { emit } from "@/lib/telemetryClient";

import { PREVIEW_LIMIT, type QualityModel } from "./explore-stats";
import { FilterPanel } from "./FilterPanel";
import { useFilteredRows, type AppliedFilter } from "./useFilteredRows";

interface DecoratedRow {
  row: PreviewRow;
  rowNum: number;
}

interface PreviewTableProps {
  cols: Column[];
  rows: DecoratedRow[];
  missingMaskRows: boolean[][];
  outlierMaskRows: boolean[][];
  highlightCol?: string;
}

function PreviewTable({
  cols,
  rows,
  missingMaskRows,
  outlierMaskRows,
  highlightCol,
}: PreviewTableProps) {
  return (
    <div className="xp-prev-tablewrap">
      <table className="xp-prev-table">
        <thead>
          <tr>
            <th className="xp-prev-rowhd">#</th>
            {cols.map((c, ci) => (
              <th
                key={ci}
                className={
                  (highlightCol === c.name ? "highlight " : "") +
                  (c.type === "numeric" ? "xp-col-num" : "")
                }
              >
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((dr, ri) => (
            <tr key={ri}>
              <td className="xp-prev-rowhd">{dr.rowNum + 1}</td>
              {cols.map((c, ci) => {
                const isMissing =
                  missingMaskRows && missingMaskRows[ri] && missingMaskRows[ri][ci];
                const isOutlier =
                  outlierMaskRows && outlierMaskRows[ri] && outlierMaskRows[ri][ci];
                const cls =
                  (isMissing ? "xp-cell-miss " : "") +
                  (isOutlier ? "xp-cell-outl " : "") +
                  (c.type === "numeric" ? "xp-col-num" : "");
                return (
                  <td key={ci} className={cls.trim()}>
                    {isMissing ? "—" : String(dr.row[ci])}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Filtered results table: no masks and no original row numbers (WEKA doesn't
 * return source indices), so sequential numbering would mislead — omit `#`. */
function FilteredTable({ cols, rows }: { cols: Column[]; rows: FilteredCell[][] }) {
  return (
    <div className="xp-prev-tablewrap">
      <table className="xp-prev-table">
        <thead>
          <tr>
            {cols.map((c, ci) => (
              <th key={ci} className={c.type === "numeric" ? "xp-col-num" : ""}>
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => {
                const cls =
                  (cell === null ? "xp-cell-miss " : "") +
                  (cols[ci]?.type === "numeric" ? "xp-col-num" : "");
                return (
                  <td key={ci} className={cls.trim()}>
                    {cell === null ? "—" : String(cell)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function matchHeader(result: DatasetFilterResult): string {
  const matches = `${result.matchCount.toLocaleString()} of ${result.totalCount.toLocaleString()} rows match`;
  if (result.matchCount === 0) return matches;
  if (result.sampled) {
    return `${matches} — showing ${result.rows.length} sampled matching rows`;
  }
  return `${matches} — showing all of them`;
}

interface DataPreviewTabProps {
  fixture: Fixture;
  rows: PreviewRow[];
  quality: QualityModel;
  /** Real backend dataset id (undefined for mock fixtures → client-side filter). */
  datasetId?: string;
}

export function DataPreviewTab({ fixture, rows, quality, datasetId }: DataPreviewTabProps) {
  const cols = fixture.columns;
  const { missingMask, outlierMask } = quality;

  const [applied, setApplied] = useState<AppliedFilter | null>(null);
  const filterQuery = useFilteredRows(datasetId, applied, {
    rows,
    columns: cols,
    missingMask,
  });

  // Value dropdowns: real profiles carry the WEKA nominal value list; mock
  // fixtures fall back to the distinct values seen in the preview sample.
  const valueOptions = useMemo(() => {
    const options: Record<string, string[]> = {};
    for (const c of cols) {
      if (c.type === "numeric") continue;
      options[c.name] = c.values ?? extractCategoricalValues(fixture, c.name);
    }
    return options;
  }, [cols, fixture]);

  // One telemetry event per applied filter, once its results arrive.
  const lastEmitted = useRef<AppliedFilter | null>(null);
  useEffect(() => {
    if (!applied || !filterQuery.data || lastEmitted.current === applied) return;
    lastEmitted.current = applied;
    emit(
      "explore.filter_applied",
      {
        ruleCount: applied.rules.length,
        mode: applied.mode,
        operators: applied.rules.map((r) => r.operator),
        matchCount: filterQuery.data.matchCount,
        totalCount: filterQuery.data.totalCount,
        real: Boolean(datasetId),
      },
      { stage: "upload" },
    );
  }, [applied, filterQuery.data, datasetId]);

  const clearFilter = (): void => {
    if (applied) emit("explore.filter_cleared", { ruleCount: applied.rules.length }, { stage: "upload" });
    setApplied(null);
  };

  const decorated: DecoratedRow[] = rows.map((row, i) => ({ row, rowNum: i }));

  // (1) Sample — first 10 rows, original order.
  const sample = decorated.slice(0, PREVIEW_LIMIT);
  const sampleMM = sample.map((dr) => missingMask[dr.rowNum]);
  const sampleOM = sample.map((dr) => outlierMask[dr.rowNum]);

  return (
    <div className="xp-prev-root">
      <FilterPanel
        columns={cols}
        valueOptions={valueOptions}
        isActive={applied !== null}
        isFetching={filterQuery.isFetching}
        onApply={(rules, mode) => setApplied({ rules, mode })}
        onClear={clearFilter}
      />

      <div className="xp-prev-legend">
        <code>—</code>
        {" means the value is missing for this row. Highlighted cells are flagged as outliers."}
      </div>

      {applied !== null ? (
        // A filter is applied — one results section replaces the three previews.
        <section className="xp-prev-block">
          <h2 className="xp-ov-h2">Matching Rows</h2>
          {filterQuery.isError ? (
            <p className="xp-ov-empty">
              {"Couldn't filter the rows — "}
              {filterQuery.error.message}
            </p>
          ) : !filterQuery.data ? (
            <p className="xp-ov-narr">Filtering rows…</p>
          ) : (
            <>
              <p className="xp-ov-narr">{matchHeader(filterQuery.data)}</p>
              {filterQuery.data.matchCount === 0 ? (
                <p className="xp-ov-empty">
                  {"No rows match these rules. Try removing a rule, switching to “Match any rule”, or use “is missing” to include rows with missing values."}
                </p>
              ) : (
                <FilteredTable cols={filterQuery.data.columns} rows={filterQuery.data.rows} />
              )}
            </>
          )}
        </section>
      ) : (
        <>
          {/* (1) Sample */}
          <section className="xp-prev-block">
            <p className="xp-ov-narr">
              Up to 10 rows from the top of the file — what typical data looks like.
            </p>
            <PreviewTable cols={cols} rows={sample} missingMaskRows={sampleMM} outlierMaskRows={sampleOM} />
          </section>
        </>
      )}

    </div>
  );
}
