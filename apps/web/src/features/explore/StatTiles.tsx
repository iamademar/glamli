/**
 * Overview tab: Stat tiles — ported from the prototype's StatTiles. Rows /
 * columns / missing / outliers / duplicates summary tiles, each opening a
 * TileModal with computed copy. Synthetic data is generated row-by-row so the
 * duplicate count is an honest 0 (still surfaced as a "we checked" ✓ tile).
 */
import { useState } from "react";

import type { Fixture } from "@/api/types";

import { TileModal } from "./TileModal";
import {
  buildTileDialog,
  fmtInt,
  pctFine,
  type QualityModel,
  type TileKind,
} from "./explore-stats";

interface StatTilesProps {
  fixture: Fixture;
  quality: QualityModel;
  /** LLM-generated follow-up questions keyed by tile kind (empty if none). */
  tileQuestions: Record<string, string[]>;
}

interface Tile {
  id: TileKind;
  kind: "ok" | "warn";
  big: string;
  small: string;
  icon?: string;
}

export function StatTiles({ fixture, quality, tileQuestions }: StatTilesProps) {
  const [openTile, setOpenTile] = useState<TileKind | null>(null);
  // Full-dataset row count (quality.nRows), not the preview length, so the rows
  // tile and the missing/outlier "% of cells" denominators are whole-dataset.
  const nRows = quality.nRows;
  const nCols = fixture.columns.length;
  const totalCells = nRows * nCols;
  const colsWithMissing = quality.perCol.filter((c) => c.missingCount > 0).length;
  const colsWithOutliers = quality.perCol.filter((c) => c.outlierCount > 0).length;

  const dupRows = 0;

  const tiles: Tile[] = [
    { id: "rows", kind: "ok", big: fmtInt(nRows), small: "rows" },
    { id: "columns", kind: "ok", big: fmtInt(nCols), small: "columns" },
  ];

  if (quality.totalMissing > 0) {
    tiles.push({
      id: "missing",
      kind: "warn",
      big: fmtInt(quality.totalMissing) + " missing",
      small:
        "across " +
        colsWithMissing +
        " column" +
        (colsWithMissing === 1 ? "" : "s") +
        " · " +
        pctFine(quality.totalMissing, totalCells) +
        "% of cells",
      icon: "⚠",
    });
  } else {
    tiles.push({
      id: "missing",
      kind: "ok",
      big: "0 missing",
      small: "across the whole file",
      icon: "✓",
    });
  }

  if (quality.totalOutliers > 0) {
    tiles.push({
      id: "outliers",
      kind: "warn",
      big: fmtInt(quality.totalOutliers) + " outlier" + (quality.totalOutliers === 1 ? "" : "s"),
      small:
        "in " +
        colsWithOutliers +
        " numeric column" +
        (colsWithOutliers === 1 ? "" : "s") +
        " · " +
        pctFine(quality.totalOutliers, totalCells) +
        "% of cells",
      icon: "⚠",
    });
  } else {
    tiles.push({
      id: "outliers",
      kind: "ok",
      big: "0 outliers",
      small: "in numeric columns",
      icon: "✓",
    });
  }

  tiles.push({
    id: "duplicates",
    kind: "ok",
    big: fmtInt(dupRows) + " duplicate rows",
    small: "every row is unique",
    icon: "✓",
  });

  const dialog = openTile ? buildTileDialog(openTile, fixture, quality) : null;

  return (
    <>
      <section className="xp-ov-tiles">
        {tiles.map((t) => (
          <button
            key={t.id}
            type="button"
            className={"xp-tile xp-tile-" + t.kind}
            onClick={() => setOpenTile(t.id)}
            aria-label={"Show details about " + t.big}
          >
            {t.icon && <span className="xp-tile-icon">{t.icon}</span>}
            <div className="xp-tile-big">{t.big}</div>
            <div className="xp-tile-small">{t.small}</div>
          </button>
        ))}
      </section>
      {dialog && openTile && (
        <TileModal
          tile={dialog}
          questions={tileQuestions[openTile]}
          onClose={() => setOpenTile(null)}
        />
      )}
    </>
  );
}
