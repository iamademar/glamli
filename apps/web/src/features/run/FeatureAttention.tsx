/**
 * Run page §05 — "What is it learning from?". Each ranked column is an expandable
 * accordion row: the collapsed line shows a 4-step "signal cells" chart + a word band
 * (Strong/Moderate/Weak/Faint) bucketing the column's importance relative to the run's
 * strongest column, plus the raw score behind a hover tooltip. Opening a row reveals a
 * plain-language direction sentence and per-value-range bins — the focus-class rate for
 * binary classification, a per-class rate behind a class picker for multiclass, or the
 * target mean as a deviation bar (with IQR) for regression — each with its row count. A
 * range with too few rows to trust (fewer than LOW_N_ROWS) reads gray + dimmed + "only N
 * rows". Tapping a bin opens a modal of real example rows (lazily fetched from the
 * attention-rows endpoint).
 *
 * Data is the verified `report.featureAttention`; when it is null (old / clustering run,
 * or a failed derivation) the caller renders the plain `FeatureBars` fallback instead.
 * All prose is deterministic tier-varied copy (reviewCopy.ts) — no LLM, no hard-coded
 * outcome words.
 */
import { type ReactNode, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { getAttentionRows } from "@/api/attentionRows";
import { queryKeys } from "@/api/queryKeys";
import type { AttentionBin, FeatureAttention as FeatureAttentionData } from "@/api/types";
import type { MlExpertise } from "@/api/auth";
import { Modal } from "@/components/Modal";
import { renderInlineCode } from "@/lib/columns";
import { emit } from "@/lib/telemetryClient";

import {
  type AttentionHighlight,
  attentionBinFootnote,
  attentionFeatureCopy,
  attentionHeaderCopy,
  attentionScoreExplanation,
} from "./reviewCopy";
import { useColumnDescriptions } from "./useColumnDescriptions";

/** A small magnifier glyph for a bin row (mirrors the mockup; no matching Icon exists). */
function BinGlass() {
  return (
    <svg
      className="rr-att-glass"
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="6" />
      <path d="m20 20-5.5-5.5" />
    </svg>
  );
}

/** The 4-step stepped importance chart; the first `level` cells are filled. */
function SignalCells({ level }: { level: 1 | 2 | 3 | 4 }) {
  return (
    <span className="rr-att-cells" aria-hidden="true">
      {[1, 2, 3, 4].map((n) => (
        <span key={n} className={"rr-att-cell" + (n <= level ? " on" : "")} />
      ))}
    </span>
  );
}

/** A stable key for a bin, used for React keys and the row-fetch query key. */
function binKey(bin: AttentionBin): string {
  return bin.kind === "nominal" ? `v:${bin.value}` : `r:${bin.lo}:${bin.hi}`;
}

function pct(rate: number): number {
  return Math.round(rate * 100);
}

/**
 * A column's importance bucketed to a 1–4 "signal" level, relative to the strongest
 * column in this run (`importance` and `max` are the raw merit/spreadShare). Purely
 * presentational — it drives the stepped signal-cells chart and its word band. Rank-
 * relative, so the top column is always level 4 and the levels read within-run, never
 * across datasets.
 */
function signalLevel(importance: number, max: number): 1 | 2 | 3 | 4 {
  const frac = max > 0 ? importance / max : 0;
  if (frac >= 0.75) return 4;
  if (frac >= 0.5) return 3;
  if (frac >= 0.25) return 2;
  return 1;
}

/** The word band shown beside the signal cells, one per level. */
function signalBand(level: 1 | 2 | 3 | 4): string {
  return { 1: "Faint signal", 2: "Weak signal", 3: "Moderate signal", 4: "Strong signal" }[
    level
  ];
}

/**
 * A bin is "low-N" (a rate from too few rows to trust) when it holds fewer than this many
 * actual rows. An ABSOLUTE floor, not a share of the total: 12% of 7 rows is noise whether
 * the dataset has 100 rows or 100,000. Drives the gray/dimmed fill + the footer key.
 */
const LOW_N_ROWS = 30;

function lowNBins(bins: AttentionBin[]): Set<AttentionBin> {
  return new Set(bins.filter((b) => b.count > 0 && b.count < LOW_N_ROWS));
}

/**
 * The single strongest range for the open feature, as the concrete facts the detail
 * sentence names (see reviewCopy.attentionFeatureCopy). Classification → the bin with the
 * highest `selectedClass` rate; regression → the bin whose target mean is furthest from the
 * overall mean. Numbers are formatted here so they match the bars exactly. Returns null
 * (→ the abstract fallback sentence) when there's no usable rate/mean data.
 */
function strongestHighlight(
  bins: AttentionBin[],
  isClassification: boolean,
  selectedClass: string,
  overallMean: number | null,
): AttentionHighlight | null {
  const usable = bins.filter((b) => b.count > 0);
  if (usable.length === 0) return null;

  if (isClassification) {
    let best: AttentionBin | null = null;
    let bestRate = -1;
    for (const b of usable) {
      const rate = b.rates?.[selectedClass];
      if (rate != null && rate > bestRate) {
        bestRate = rate;
        best = b;
      }
    }
    if (!best) return null;
    return {
      kind: "class",
      classLabel: selectedClass,
      rangeLabel: best.label,
      ratePct: pct(bestRate),
    };
  }

  if (overallMean == null) return null;
  let best: AttentionBin | null = null;
  let bestDev = -1;
  for (const b of usable) {
    if (b.targetMean == null) continue;
    const dev = Math.abs(b.targetMean - overallMean);
    if (dev > bestDev) {
      bestDev = dev;
      best = b;
    }
  }
  if (!best || best.targetMean == null) return null;
  return {
    kind: "target",
    rangeLabel: best.label,
    mean: formatNumber(best.targetMean),
    higher: best.targetMean >= overallMean,
  };
}

/* ------------------------------------------------------- classification bins --- */

function ClassBins({
  bins,
  focusClass,
  lowN,
  onOpen,
}: {
  bins: AttentionBin[];
  focusClass: string;
  lowN: Set<AttentionBin>;
  onOpen: (bin: AttentionBin) => void;
}) {
  const rateOf = (b: AttentionBin) => b.rates?.[focusClass] ?? 0;
  return (
    <>
      {bins.map((b) => {
        const rate = rateOf(b);
        const isLowN = lowN.has(b);
        return (
          <button
            key={binKey(b)}
            type="button"
            className={"rr-att-bin" + (isLowN ? " low-n" : "")}
            onClick={() => onOpen(b)}
            disabled={b.count === 0}
          >
            <span className="rr-att-bin-label">
              <BinGlass />
              {b.label}
            </span>
            <span className="rr-att-bin-track">
              {/* Absolute fill: the raw rate out of 100, so "59%" fills 59% of the track. */}
              <span className="rr-att-bin-fill" style={{ width: `${pct(rate)}%` }} />
            </span>
            <span className="rr-att-bin-value mono">
              {pct(rate)}% say “{focusClass}”
              <span className="rr-att-bin-count">
                {isLowN ? "only " : ""}
                {b.count.toLocaleString()} rows
              </span>
            </span>
          </button>
        );
      })}
    </>
  );
}

/* ------------------------------------------------------------- regression bins --- */

function TargetBins({
  bins,
  overallMean,
  lowN,
  onOpen,
}: {
  bins: AttentionBin[];
  overallMean: number | null;
  lowN: Set<AttentionBin>;
  onOpen: (bin: AttentionBin) => void;
}) {
  const mean = overallMean ?? 0;
  // Symmetric scale around the overall mean: the widest deviation (of a mean or an IQR
  // edge) sets the half-span, so every bar shares one axis centred on the mean tick.
  const span =
    Math.max(
      ...bins.flatMap((b) => {
        const m = b.targetMean ?? mean;
        const [q1, q3] = b.targetIqr ?? [m, m];
        return [Math.abs(m - mean), Math.abs(q1 - mean), Math.abs(q3 - mean)];
      }),
      0.0001,
    );
  const x = (v: number) => 50 + ((v - mean) / span) * 46;

  return (
    <>
      {bins.map((b) => {
        const m = b.targetMean ?? mean;
        const pos = m >= mean;
        const left = Math.min(x(mean), x(m));
        const w = Math.abs(x(m) - x(mean));
        const [q1, q3] = b.targetIqr ?? [m, m];
        const dev = m - mean;
        const isLowN = lowN.has(b);
        return (
          <button
            key={binKey(b)}
            type="button"
            className={"rr-att-bin" + (isLowN ? " low-n" : "")}
            onClick={() => onOpen(b)}
            disabled={b.count === 0}
          >
            <span className="rr-att-bin-label">
              <BinGlass />
              {b.label}
            </span>
            <span className="rr-att-dev-track">
              <span className="rr-att-dev-axis" />
              <span
                className="rr-att-dev-whisker"
                style={{ left: `${x(q1).toFixed(1)}%`, width: `${(x(q3) - x(q1)).toFixed(1)}%` }}
              />
              <span
                className={"rr-att-dev-bar " + (pos ? "pos" : "neg")}
                style={{ left: `${left.toFixed(1)}%`, width: `${w.toFixed(1)}%` }}
              />
              <span className="rr-att-dev-center" />
            </span>
            <span className="rr-att-bin-value mono">
              {formatNumber(m)}{" "}
              <span className={pos ? "pos" : "neg"}>
                ({dev >= 0 ? "+" : "−"}
                {formatNumber(Math.abs(dev))})
              </span>
              <span className="rr-att-bin-count">
                {isLowN ? "only " : ""}
                {b.count.toLocaleString()} rows
              </span>
            </span>
          </button>
        );
      })}
    </>
  );
}

function formatNumber(v: number): string {
  // Whole numbers read cleanly; otherwise two decimals. Locale grouping matches the
  // rest of the review page (toLocaleString).
  const rounded = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100;
  return rounded.toLocaleString();
}

/* -------------------------------------------------------------- example modal --- */

function BinRowsModal({
  runId,
  attribute,
  bin,
  classAttribute,
  onClose,
}: {
  runId: string;
  attribute: string;
  bin: AttentionBin;
  classAttribute: string | null;
  onClose: () => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.attentionRows(runId, attribute, binKey(bin)),
    queryFn: () =>
      getAttentionRows(runId, {
        attribute,
        lo: bin.kind === "numeric" ? bin.lo : null,
        hi: bin.kind === "numeric" ? bin.hi : null,
        value: bin.kind === "nominal" ? bin.value : null,
      }),
    staleTime: Infinity, // the dataset is frozen once the run has completed
    retry: 1,
  });

  const cols = data && data.rows.length > 0 ? Object.keys(data.rows[0]) : [];
  const outcomeCol = data?.classAttribute ?? classAttribute;

  const sub = data
    ? `${data.sampled} example ${data.sampled === 1 ? "row" : "rows"} in this range` +
      (data.matched > data.sampled ? ` (of ${data.matched.toLocaleString()})` : "") +
      "."
    : "";

  return (
    <Modal
      titleId="rr-att-modal-title"
      title={
        <>
          <code className="rr-att-modal-code">{attribute}</code> · {bin.label}
        </>
      }
      panelClassName="modal-panel--wide"
      onClose={onClose}
      footer={
        <span className="muted small">
          Illustrative sample, not the full dataset. Rates elsewhere in this view are
          computed over all rows.
        </span>
      }
    >
      {sub && <div className="muted small rr-att-modal-sub">{sub}</div>}
      {isLoading && <div className="muted rr-att-modal-state">Loading example rows…</div>}
      {isError && (
        <div className="muted rr-att-modal-state">Could not load example rows.</div>
      )}
      {data && data.rows.length === 0 && (
        <div className="muted rr-att-modal-state">No rows fell in this range.</div>
      )}
      {data && data.rows.length > 0 && (
        <div className="rr-att-modal-tablewrap">
          <table className="rr-att-table">
            <thead>
              <tr>
                {cols.map((c) => (
                  <th
                    key={c}
                    className={
                      (c === attribute ? "hl " : "") + (c === outcomeCol ? "outcome" : "")
                    }
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, i) => (
                <tr key={i}>
                  {cols.map((c) => {
                    const val = row[c];
                    if (c === outcomeCol) {
                      return (
                        <td key={c}>
                          <span className="rr-att-chip">{String(val)}</span>
                        </td>
                      );
                    }
                    return (
                      <td key={c} className={c === attribute ? "hl mono" : ""}>
                        {val == null ? "—" : String(val)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

/* --------------------------------------------------------------- description --- */

/** Escape a string for safe inclusion in a RegExp. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Renders a free-text note with every dataset column-name mention wrapped in
 * `<strong className="mono">` — the same treatment /domain gives column/target names
 * (features/domain/predictCopy.tsx). Whole-word, case-insensitive; the original casing the
 * participant typed is preserved. Names are matched longest-first so `contact_date` wins
 * over `contact`. Returns the plain string when there are no names to match.
 */
function highlightColumns(text: string, columnNames: string[]): ReactNode {
  const names = columnNames.filter(Boolean);
  if (names.length === 0) return text;
  const pattern = names
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  const re = new RegExp(`\\b(${pattern})\\b`, "gi");
  const known = new Set(names.map((n) => n.toLowerCase()));
  // split() with a capture group keeps the delimiters (the matched names) in the array.
  return text.split(re).map((part, i) =>
    known.has(part.toLowerCase()) ? (
      <strong key={i} className="mono">
        {part}
      </strong>
    ) : (
      part
    ),
  );
}

/**
 * The Description cell: the participant's own one-line note, ellipsised to fit its column.
 * When the text is actually clipped, hovering (or focusing) it reveals a styled popover
 * with the full note — mirroring the card's other hover tooltips (ScoreHelp / FoldMarker).
 * Truncation is measured on hover (scrollWidth > clientWidth), so short notes never get a
 * redundant popover and no layout observer is needed. No native `title` — the full string
 * is already in the DOM (only visually clipped by CSS), so screen readers read it, and a
 * `title` would stack a second, native tooltip on top of the styled one.
 */
function DescCell({
  description,
  columnNames,
}: {
  description: string;
  columnNames: string[];
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  const measure = () => {
    const el = ref.current;
    return !!el && el.scrollWidth > el.clientWidth;
  };

  const rendered = highlightColumns(description, columnNames);

  return (
    <span className="rr-att-desc-wrap">
      <span
        ref={ref}
        className="rr-att-desc"
        onMouseEnter={() => setOpen(measure())}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(measure())}
        onBlur={() => setOpen(false)}
      >
        {rendered}
      </span>
      {open && (
        <span className="rr-att-desc-pop" role="tooltip">
          {rendered}
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------- score popover --- */

/**
 * The ranking-score cell as a hover/focus tooltip: the score is a button that reveals a
 * small popover explaining how the number is computed (tier- and task-varied copy). It
 * opens on mouse hover AND keyboard focus and closes on mouse-leave/blur — mirroring the
 * fold-spread tick tooltip (reviewVisuals.tsx FoldMarker) so it works for pointer and
 * keyboard alike; the full text is also the aria-label so screen readers get it without
 * the visual popover. It sits as its own interactive element (a sibling of the row's
 * expand button), so it never toggles the row. Emits one telemetry event per open.
 */
function ScoreHelp({
  scoreText,
  attribute,
  tier,
  taskType,
  classLabels,
}: {
  scoreText: string;
  attribute: string;
  tier: MlExpertise;
  taskType: "classification" | "regression";
  classLabels: string[] | null | undefined;
}) {
  const [open, setOpen] = useState(false);

  const reveal = () =>
    setOpen((wasOpen) => {
      // Emit only on the closed→open transition, so hover-flicker doesn't spam telemetry.
      if (!wasOpen) {
        emit(
          "subview.opened",
          { subview: "attention_score_help", column: attribute },
          { stage: "run" },
        );
      }
      return true;
    });

  const label = `How the score for ${attribute} is calculated`;

  return (
    <span className="rr-att-scorehelp">
      <button
        type="button"
        className="rr-att-scorehelp-btn mono"
        aria-label={label}
        onMouseEnter={reveal}
        onMouseLeave={() => setOpen(false)}
        onFocus={reveal}
        onBlur={() => setOpen(false)}
      >
        {scoreText}
      </button>
      {open && (
        <span className="rr-att-scorehelp-pop" role="tooltip">
          {attentionScoreExplanation(tier, taskType, classLabels)}
        </span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------- section --- */

export function FeatureAttention({
  runId,
  attention,
  tier,
}: {
  runId: string;
  attention: FeatureAttentionData;
  tier: MlExpertise;
}) {
  const isClassification = attention.taskType === "classification";
  const classLabels = attention.classLabels ?? [];
  const multiclass = isClassification && classLabels.length > 2;

  // The participant's own Domain-stage note per column, to remind them what it is.
  const { describe, columnNames } = useColumnDescriptions();

  // The selected class for the rate bars. Defaults to the focus class (the rarest,
  // matching q3/q4); the picker only appears for multiclass.
  const [selectedClass, setSelectedClass] = useState<string>(
    attention.focusClass ?? classLabels[0] ?? "",
  );
  const [openAttr, setOpenAttr] = useState<string | null>(
    attention.features[0]?.attribute ?? null,
  );
  const [modalBin, setModalBin] = useState<{ attribute: string; bin: AttentionBin } | null>(
    null,
  );

  const maxImportance = useMemo(
    () =>
      Math.max(
        ...attention.features.map((f) => f.merit ?? f.spreadShare ?? 0),
        0.0001,
      ),
    [attention.features],
  );

  const openBin = (attribute: string, bin: AttentionBin) => {
    setModalBin({ attribute, bin });
    emit(
      "subview.opened",
      { subview: "attention_bin", column: attribute, bin: bin.label },
      { stage: "run" },
    );
  };

  const toggleRow = (attribute: string) =>
    setOpenAttr((cur) => (cur === attribute ? null : attribute));

  return (
    <div className="card card-pad rr-att-card">
      {multiclass && (
        <div className="rr-att-picker" role="group" aria-label="Choose an outcome to show rates for">
          <span className="rr-att-picker-label">Show rates for</span>
          {classLabels.map((label) => (
            <button
              key={label}
              type="button"
              className={"rr-att-class-btn mono" + (label === selectedClass ? " active" : "")}
              aria-pressed={label === selectedClass}
              onClick={() => setSelectedClass(label)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div className="rr-att-headrow" aria-hidden="true">
        <span className="rr-att-headrow-name">Column</span>
        <span className="rr-att-headrow-desc">Description</span>
        <span className="rr-att-headrow-signal">
          {attentionHeaderCopy(tier, attention.taskType)}
        </span>
      </div>

      {attention.features.map((f) => {
        const open = openAttr === f.attribute;
        const level = signalLevel(f.merit ?? f.spreadShare ?? 0, maxImportance);
        const scoreText =
          f.spreadShare != null ? `${pct(f.spreadShare)}%` : (f.merit ?? 0).toFixed(3);
        const lowN = lowNBins(f.bins);
        const anyLowN = lowN.size > 0;
        const description = describe(f.attribute);
        return (
          <div key={f.attribute} className={"rr-att-row" + (open ? " open" : "")}>
            <div className="rr-att-toprow">
              <button
                type="button"
                className="rr-att-header"
                aria-expanded={open}
                onClick={() => toggleRow(f.attribute)}
              >
                <span className="rr-att-name mono">{f.attribute}</span>
                {description ? (
                  <DescCell description={description} columnNames={columnNames} />
                ) : (
                  <span className="rr-att-desc" />
                )}
                <SignalCells level={level} />
                <span className="rr-att-band">{signalBand(level)}</span>
              </button>
              <ScoreHelp
                scoreText={scoreText}
                attribute={f.attribute}
                tier={tier}
                taskType={attention.taskType}
                classLabels={attention.classLabels}
              />
              <button
                type="button"
                className="rr-att-chevron-btn"
                aria-expanded={open}
                aria-label={`${open ? "Collapse" : "Expand"} ${f.attribute}`}
                onClick={() => toggleRow(f.attribute)}
              >
                <svg
                  className="rr-att-chevron"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </div>
            {open && (
              <div className="rr-att-detail">
                <p className="rr-att-direction">
                  {renderInlineCode(
                    attentionFeatureCopy(
                      tier,
                      f.attribute,
                      strongestHighlight(
                        f.bins,
                        isClassification,
                        selectedClass,
                        attention.targetMean ?? null,
                      ),
                    ),
                  )}
                </p>
                {isClassification ? (
                  <ClassBins
                    bins={f.bins}
                    focusClass={selectedClass}
                    lowN={lowN}
                    onOpen={(bin) => openBin(f.attribute, bin)}
                  />
                ) : (
                  <TargetBins
                    bins={f.bins}
                    overallMean={attention.targetMean ?? null}
                    lowN={lowN}
                    onOpen={(bin) => openBin(f.attribute, bin)}
                  />
                )}
                <div className="rr-att-binfoot muted small">
                  <span>
                    {attentionBinFootnote(
                      attention.taskType,
                      isClassification ? selectedClass : null,
                    )}
                  </span>
                  {anyLowN && (
                    <span className="rr-att-binfoot-key">
                      <span className="rr-att-binfoot-swatch" aria-hidden="true" />
                      too few rows to trust
                    </span>
                  )}
                </div>
                <p className="rr-att-footnote muted small">
                  Tap a range to see example rows.
                </p>
              </div>
            )}
          </div>
        );
      })}

      {modalBin && (
        <BinRowsModal
          runId={runId}
          attribute={modalBin.attribute}
          bin={modalBin.bin}
          classAttribute={null}
          onClose={() => setModalBin(null)}
        />
      )}
    </div>
  );
}
