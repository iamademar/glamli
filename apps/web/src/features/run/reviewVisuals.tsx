/**
 * Shared review visuals for the Run results page — extracted from the retired
 * ModelCardModal so the single-page 6-question review can inline them. Each is a
 * pure presentational component over the verified report/model-card shapes: a
 * CV fold-spread strip, a feature-importance bar list (with optional leakage
 * flags), a regression actual-vs-predicted plot, a confusion matrix table, and
 * the minority-class caught/missed strip. No fetching, no LLM text.
 */
import { type CSSProperties, useState } from "react";

import type { MlExpertise } from "@/api/auth";
import type { CvVariation, FeatureRankEntry, MinorityRecallStat } from "@/api/types";

import { foldMeanCopy, foldTickCopy } from "./reviewCopy";

/**
 * A single hover/focus marker on the fold-spread strip (one fold tick, or the
 * mean). Opens a tier-worded tooltip on mouse hover AND keyboard focus so it
 * works for pointer and keyboard alike; the full text is also the aria-label so
 * screen readers get it without the visual popover. The tick/mean class governs
 * the visual mark. The tooltip is centred over the mark in the middle of the
 * track but slides toward alignment with the mark at the two ends (left edge at
 * the far left, right edge at the far right) so edge tooltips stay on-screen
 * instead of overflowing — the shift is `left`% interpolated to a -100%…0%
 * translate and exposed to CSS as `--tip-shift`.
 */
function FoldMarker({
  left,
  markClass,
  text,
}: {
  left: number;
  markClass: string;
  text: string;
}) {
  const [open, setOpen] = useState(false);
  const tipShift = -left; // 0% at far left, -50% mid, -100% at far right
  return (
    <span className="mc-foldspread-markwrap" style={{ left: `${left}%` }}>
      <button
        type="button"
        className={markClass}
        aria-label={text}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      />
      {open && (
        <span
          className="mc-foldspread-tip"
          role="tooltip"
          style={{ "--tip-shift": `${tipShift}%` } as CSSProperties}
        >
          {text}
        </span>
      )}
    </span>
  );
}

/** CV fold-spread strip: the fold scores as a min–max range with the mean marked. */
export function FoldSpread({ cv, tier }: { cv: CvVariation; tier: MlExpertise }) {
  const span = cv.max - cv.min || 1;
  const meanPct = ((cv.mean - cv.min) / span) * 100;
  return (
    <div className="mc-foldspread">
      <div className="mc-foldspread-track">
        {cv.scores.map((s, i) => (
          <FoldMarker
            key={i}
            left={((s - cv.min) / span) * 100}
            markClass="mc-foldspread-tick"
            text={foldTickCopy(tier, i, s.toFixed(3), cv.metric)}
          />
        ))}
        <FoldMarker
          left={meanPct}
          markClass="mc-foldspread-mean"
          text={foldMeanCopy(tier, cv.mean.toFixed(3), cv.metric)}
        />
      </div>
      <div className="mc-foldspread-scale">
        <span>{cv.min.toFixed(3)}</span>
        <span className="muted">
          {cv.folds} folds · {cv.metric}
        </span>
        <span>{cv.max.toFixed(3)}</span>
      </div>
    </div>
  );
}

/**
 * Feature-importance bar list (sequential magnitude — one accent hue), most influential
 * column first.
 */
export function FeatureBars({ ranking }: { ranking: FeatureRankEntry[] }) {
  const top = ranking.slice(0, 8);
  const max = Math.max(...top.map((r) => r.merit), 0.0001);
  return (
    <div className="mc-featurebars">
      {top.map((r) => (
        <div className="mc-featurebar-row" key={r.attribute + r.index}>
          <span className="mc-featurebar-name" title={r.attribute}>
            {r.attribute}
          </span>
          <span className="mc-featurebar-track">
            <span
              className="mc-featurebar-fill"
              style={{ width: `${(r.merit / max) * 100}%` }}
            />
          </span>
          <span className="mc-featurebar-merit">{r.merit.toFixed(3)}</span>
        </div>
      ))}
    </div>
  );
}

/** Regression actual-vs-predicted scatter, drawn as a small square SVG with a y=x line. */
export function ErrorPlot({
  points,
}: {
  points: Array<{ actual: number; predicted: number }>;
}) {
  const size = 220;
  const pad = 6;
  const all = points.flatMap((p) => [p.actual, p.predicted]);
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;
  const scale = (v: number) => pad + ((v - min) / span) * (size - 2 * pad);
  return (
    <svg
      className="mc-errorplot"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Actual versus predicted values; points on the diagonal are exact predictions."
    >
      {/* y = x reference: a perfect prediction lands on this line. */}
      <line
        x1={pad}
        y1={size - pad}
        x2={size - pad}
        y2={pad}
        className="mc-errorplot-diag"
      />
      {points.map((p, i) => (
        <circle
          key={i}
          cx={scale(p.actual)}
          cy={size - scale(p.predicted)}
          r={2.5}
          className="mc-errorplot-dot"
        />
      ))}
    </svg>
  );
}

/** Confusion matrix table: green diagonal (correct), red off-diagonal (mistakes). */
export function ConfusionTable({
  matrix,
  labels,
}: {
  matrix: number[][];
  labels: string[];
}) {
  return (
    <table className="mc-confusion-table">
      <thead>
        <tr>
          <th />
          {labels.map((label) => (
            <th key={label}>Predicted {label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {matrix.map((row, i) => (
          <tr key={labels[i] ?? i}>
            <th>Actual {labels[i]}</th>
            {row.map((value, j) => (
              <td key={j} className={i === j ? "mc-cell-correct" : "mc-cell-wrong"}>
                {value.toLocaleString()}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The minority-class big-number strip (who it misses). */
export function MinorityStrip({ recall }: { recall: MinorityRecallStat }) {
  return (
    <div className="mc-mistakes-ministats">
      <div>
        <div className="mc-ministat-value">{recall.actual.toLocaleString()}</div>
        <div className="mc-ministat-label">actual {recall.classLabel} rows</div>
      </div>
      <div>
        <div className="mc-ministat-value good">{recall.found.toLocaleString()}</div>
        <div className="mc-ministat-label">
          {recall.classLabel} rows found ({Math.round(recall.recall * 100)}%)
        </div>
      </div>
      <div>
        <div className="mc-ministat-value bad">{recall.missed.toLocaleString()}</div>
        <div className="mc-ministat-label">
          {recall.classLabel} rows missed ({Math.round((1 - recall.recall) * 100)}%)
        </div>
      </div>
    </div>
  );
}
