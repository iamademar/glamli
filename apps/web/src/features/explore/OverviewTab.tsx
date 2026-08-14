/**
 * Overview tab — ported from the prototype's overview composition. Stat tiles,
 * a clickable "Columns in this file" grid, and the Missing-/Outliers-by-
 * Attribute ranked lists. The cross-file banner replaces the (removed) Class
 * Distribution chart on non-target files.
 */
import type { Fixture } from "@/api/types";

import { StatTiles } from "./StatTiles";
import { fmtInt, pctFine, type ColumnKind, type QualityModel, type TargetCtx } from "./explore-stats";

// ── Cross-file banner for non-target files ───────────────────────────
interface CrossFileBannerProps {
  targetCtx: TargetCtx;
}

export function CrossFileBanner({ targetCtx }: CrossFileBannerProps) {
  if (targetCtx.resolvable) return null;
  // No-target-chosen state renders nothing.
  if (!targetCtx.targetColName) return null;
  return (
    <section className="xp-banner">
      <span className="xp-banner-icon" aria-hidden="true">
        ↗
      </span>
      <div>
        <div className="xp-banner-title">
          {"The prediction target "}
          <code>{targetCtx.targetColName}</code>
          {" is in a different file."}
        </div>
        <div className="xp-banner-body">
          The distributions and data quality below still apply.
        </div>
      </div>
    </section>
  );
}

// ── Columns in this file (tile grid → modal) ─────────────────────────
interface ColumnsGridProps {
  fixture: Fixture;
  quality: QualityModel;
  onOpenColumn: (idx: number) => void;
}

const CHIP_MAP: Record<ColumnKind, { label: string; cls: string }> = {
  numeric: { label: "Numeric", cls: "num" },
  category: { label: "Category", cls: "cat" },
  yesno: { label: "Yes / No", cls: "yn" },
  id: { label: "ID-like", cls: "id" },
};

export function ColumnsGrid({ fixture, quality, onOpenColumn }: ColumnsGridProps) {
  const cols = fixture.columns;
  return (
    <section className="xp-ov-block">
      <h2 className="xp-ov-h2">Columns in this file</h2>
      <p className="xp-ov-narr">
        {cols.length +
          " column" +
          (cols.length === 1 ? "" : "s") +
          " total. Click any column to see how its values are distributed and what the system will do with it."}
      </p>
      <div className="xp-col-grid">
        {cols.map((c, ci) => {
          const qcol = quality.perCol[ci];
          const kind: ColumnKind = qcol ? qcol.kind : "category";
          const chip = CHIP_MAP[kind] || CHIP_MAP.category;
          const missingCount = qcol ? qcol.missingCount : 0;
          const outlierCount = qcol ? qcol.outlierCount : 0;
          const rareValue = qcol ? qcol.rareValue : false;
          return (
            <button
              key={c.name}
              type="button"
              className="xp-col-tile"
              onClick={() => onOpenColumn(ci)}
              aria-label={"Show details for column " + c.name}
            >
              <div className="xp-col-tile-name mono">{c.name}</div>
              <div className="xp-col-tile-row">
                <span className={"xp-chip " + chip.cls}>{chip.label}</span>
                {missingCount > 0 && (
                  <span className="xp-chip miss">{fmtInt(missingCount) + " missing"}</span>
                )}
                {outlierCount > 0 && (
                  <span className="xp-chip outl">{fmtInt(outlierCount) + " outliers"}</span>
                )}
                {rareValue && <span className="xp-chip flag">⚠ rare value</span>}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

// ── Missing-by-Attribute ranked list ─────────────────────────────────
interface RankedListProps {
  quality: QualityModel;
  onJumpToColumn: (name: string) => void;
}

export function MissingByAttribute({ quality, onJumpToColumn }: RankedListProps) {
  const nRows = quality.nRows;
  const ranked = quality.perCol
    .filter((c) => c.missingCount > 0)
    .sort((a, b) => b.missingCount - a.missingCount);

  if (ranked.length === 0) {
    return (
      <section className="xp-ov-block" id="ov-missing">
        <h2 className="xp-ov-h2">Missing Values by Column</h2>
        <p className="xp-ov-empty">No missing values in any column. ✓</p>
      </section>
    );
  }

  const max = ranked[0].missingCount;
  return (
    <section className="xp-ov-block" id="ov-missing">
      <h2 className="xp-ov-h2">Missing Values by Column</h2>
      <p className="xp-ov-narr">
        {ranked.length +
          " column" +
          (ranked.length === 1 ? "" : "s") +
          " have small gaps. The system fills these automatically before training — nothing for you to do."}
      </p>
      <div className="xp-rank-list">
        {ranked.map((c) => (
          <button
            key={c.name}
            className="xp-rank-row"
            onClick={() => onJumpToColumn(c.name)}
            aria-label={"Open details for " + c.name}
          >
            <span className="xp-rank-name mono">{c.name}</span>
            <div className="xp-bar-track">
              <div
                className="xp-bar-fill"
                style={{ width: Math.round((c.missingCount / max) * 100) + "%" }}
              />
            </div>
            <span className="xp-rank-val">
              {fmtInt(c.missingCount) + " (" + pctFine(c.missingCount, nRows) + "%)"}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ── Outliers-by-Attribute ranked list ────────────────────────────────
export function OutliersByAttribute({ quality, onJumpToColumn }: RankedListProps) {
  const nRows = quality.nRows;
  const ranked = quality.perCol
    .filter((c) => c.outlierCount > 0)
    .sort((a, b) => b.outlierCount - a.outlierCount);

  if (ranked.length === 0) {
    return (
      <section className="xp-ov-block" id="ov-outliers">
        <h2 className="xp-ov-h2">Outliers by Column</h2>
        <p className="xp-ov-empty">No outliers detected in any numeric column. ✓</p>
      </section>
    );
  }

  const max = ranked[0].outlierCount;
  const worst = ranked[0];
  const narration =
    "`" +
    worst.name +
    "` has " +
    fmtInt(worst.outlierCount) +
    " unusually high or low value" +
    (worst.outlierCount === 1 ? "" : "s") +
    ". The system keeps them but rescales the column so extreme cases " +
    "don’t dominate training.";

  return (
    <section className="xp-ov-block" id="ov-outliers">
      <h2 className="xp-ov-h2">Outliers by Column</h2>
      <p className="xp-ov-narr">{narration}</p>
      <div className="xp-rank-list">
        {ranked.map((c) => (
          <button
            key={c.name}
            className="xp-rank-row"
            onClick={() => onJumpToColumn(c.name)}
            aria-label={"Open details for " + c.name}
          >
            <span className="xp-rank-name mono">{c.name}</span>
            <div className="xp-bar-track">
              <div
                className="xp-bar-fill xp-bar-fill-warn"
                style={{ width: Math.round((c.outlierCount / max) * 100) + "%" }}
              />
            </div>
            <span className="xp-rank-val">
              {fmtInt(c.outlierCount) + " (" + pctFine(c.outlierCount, nRows) + "%)"}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ── Overview tab composition ─────────────────────────────────────────
interface OverviewTabProps {
  fixture: Fixture;
  quality: QualityModel;
  targetCtx: TargetCtx;
  /** LLM-generated follow-up questions keyed by tile kind (empty if none). */
  tileQuestions: Record<string, string[]>;
  onOpenColumn: (idx: number) => void;
  onJumpToColumn: (name: string) => void;
}

export function OverviewTab({
  fixture,
  quality,
  targetCtx,
  tileQuestions,
  onOpenColumn,
  onJumpToColumn,
}: OverviewTabProps) {
  return (
    <div role="tabpanel" className="xp-tabpanel">
      {!targetCtx.resolvable && <CrossFileBanner targetCtx={targetCtx} />}
      <StatTiles fixture={fixture} quality={quality} tileQuestions={tileQuestions} />
      <ColumnsGrid fixture={fixture} quality={quality} onOpenColumn={onOpenColumn} />
      <MissingByAttribute quality={quality} onJumpToColumn={onJumpToColumn} />
      <OutliersByAttribute quality={quality} onJumpToColumn={onJumpToColumn} />
    </div>
  );
}
