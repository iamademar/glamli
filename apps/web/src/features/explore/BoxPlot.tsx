/**
 * Box-plot glyph (gated Technical view) — ported from the prototype's BoxPlot.
 * Positions whiskers / IQR box / median / a few outlier dots along a 0–100%
 * track scaled to [min, max].
 */
import type { NumericStats } from "./explore-stats";

interface BoxPlotProps {
  stats: NumericStats;
}

export function BoxPlot({ stats }: BoxPlotProps) {
  const lo = stats.min;
  const hi = stats.max;
  const span = hi - lo || 1;
  const at = (v: number): number => ((v - lo) / span) * 100;
  const whiskLo = Math.max(stats.min, stats.loFence);
  const whiskHi = Math.min(stats.max, stats.hiFence);
  const outs: number[] = [];
  const seen = new Set<number>();
  for (const v of stats.nums) {
    if (v < stats.loFence || v > stats.hiFence) {
      const p = Math.round(at(v));
      if (!seen.has(p)) {
        seen.add(p);
        outs.push(p);
      }
      if (outs.length >= 6) break;
    }
  }
  return (
    <div className="xp-box" aria-label={(stats.label ?? "") + " box plot"}>
      <div className="xp-box-axis" />
      <div className="xp-box-whisk" style={{ left: at(whiskLo) + "%" }} />
      <div className="xp-box-whisk" style={{ left: at(whiskHi) + "%" }} />
      <div
        className="xp-box-iqr"
        style={{ left: at(stats.q1) + "%", width: at(stats.q3) - at(stats.q1) + "%" }}
      />
      <div className="xp-box-med" style={{ left: at(stats.med) + "%" }} />
      {outs.map((p, i) => (
        <div className="xp-box-out" key={i} style={{ left: p + "%" }} />
      ))}
    </div>
  );
}
