/**
 * The Run results §Q1 model leaderboard — three layers of progressive disclosure.
 *
 *   Layer 1  the collapsed row: rank · model · pill · score · caret
 *   Layer 2  the expanded review: a deterministic, number-bearing sentence (rowProse)
 *   Layer 3  the verification chips, behind a nested "Show the numbers" toggle
 *
 * Which layer a fact lands in varies by TIER, but no fact is ever gated: every
 * verdict-bearing number (uplift over baseline, minority recall, CV spread) is stated in
 * the Layer-2 prose for all three tiers. The Layer-3 chips only re-state those numbers
 * in a scannable form, which is why beginner can defer all of them (CHIP_CUT) without
 * losing anything. This is the leaderboard's version of the hero's TILE_CUT split.
 *
 * Rows expand inline (lazy per-candidate Model Card fetch); only one is open at a time,
 * and there is no per-candidate modal.
 */
import { useState, type ReactNode } from "react";

import type { MlExpertise } from "@/api/auth";
import type { CandidateResult, ModelCard, ModelReport } from "@/api/types";
import { Icon } from "@/components/Icon";
import { emit } from "@/lib/telemetryClient";

import {
  chipGloss,
  rowProse,
  ROW_PILL,
  ROW_STATUS_PILL,
  STATUS_CLASS,
  type ChipKind,
  type RowProseFacts,
} from "./reviewCopy";
import { cvBand, deltaBand, lowerIsBetter, metricLabel, recallBand } from "./reviewMetrics";
import { useCandidateCard } from "./useCandidateCard";

/**
 * How many row stat chips surface before the nested toggle, per tier. Mirrors the hero's
 * TILE_CUT: build the chips in priority order once, then slice.
 *
 * beginner 0 — every chip sits behind the toggle. Nothing is gated: those same facts are
 *   already stated in the Layer-2 prose, so the chips are a numeric re-statement, not the
 *   only route to the information.
 * advanced Infinity — slice(cut) is the whole list and slice(cut) the empty remainder, so
 *   the hidden-empty guard drops the toggle with no special case.
 */
const CHIP_CUT: Record<MlExpertise, number> = {
  beginner: 0,
  intermediate: 3,
  advanced: Infinity,
};

/** The nested disclosure's label, per tier. Advanced never renders it (CHIP_CUT Infinity). */
const CHIP_TOGGLE_LABEL: Record<MlExpertise, { show: string; hide: string }> = {
  beginner: { show: "Show the numbers", hide: "Hide the numbers" },
  intermediate: { show: "More metrics", hide: "Fewer metrics" },
  advanced: { show: "More metrics", hide: "Fewer metrics" },
};

/* --------------------------------------------------------------- pills --- */

function badgeFor(
  c: CandidateResult,
  report: ModelReport,
  winnerCard: ModelCard | null,
  tier: MlExpertise,
  delta: number | null,
): { text: string; cls: string } | null {
  // Advanced carries the magnitude on the pill itself ("below baseline −0.041"). Not on
  // the baseline row (+0.000 is meaningless) nor the winner (its pill states the verdict).
  const withDelta = (text: string) =>
    tier === "advanced" && delta != null
      ? `${text} ${delta >= 0 ? "+" : "−"}${Math.abs(delta).toFixed(3)}`
      : text;

  if (c.failed) return { text: ROW_PILL.failed[tier], cls: "danger" };
  if (c.isSelected) {
    if (winnerCard) {
      return {
        text: ROW_STATUS_PILL[winnerCard.verdict.status][tier],
        cls: STATUS_CLASS[winnerCard.verdict.status],
      };
    }
    return { text: ROW_PILL.best[tier], cls: "good" };
  }
  if (c.isBaseline) return { text: ROW_PILL.baseline[tier], cls: "neutral" };
  // "Below baseline" means worse than the floor — which is a HIGHER value for error
  // metrics (rmse/mae) and a lower value otherwise. Direction from the report's metric.
  if (c.primaryMetricValue != null) {
    const worse = lowerIsBetter(report.primaryMetricName);
    const belowBaseline = worse
      ? c.primaryMetricValue > report.baselineMetricValue
      : c.primaryMetricValue < report.baselineMetricValue;
    if (belowBaseline) return { text: withDelta(ROW_PILL.belowBaseline[tier]), cls: "danger" };
  }
  if (c.rank === 2) return { text: withDelta(ROW_PILL.runnerUp[tier]), cls: "neutral" };
  return null;
}

/* --------------------------------------------------------------- chips --- */

/** One Layer-3 verification chip. Built in priority order, then cut at the tier's threshold. */
interface RowChip {
  key: string;
  label: ReactNode;
  value: ReactNode;
  kind: ChipKind;
  /** Band name for the gloss lookup; null for chips that carry no verdict. */
  band: string | null;
  /** Emphasis on the gloss line only — the value itself stays neutral. */
  tone?: "warn" | "bad";
}

function renderChip(tier: MlExpertise) {
  return function chip(c: RowChip) {
    const gloss = c.band ? chipGloss(tier, c.kind, c.band) : null;
    return (
      <div className="rr-chip-stat" key={c.key}>
        <div className="rr-chip-label">{c.label}</div>
        <div className="rr-chip-value">{c.value}</div>
        {gloss && <div className={"rr-chip-gloss" + (c.tone ? " " + c.tone : "")}>{gloss}</div>}
      </div>
    );
  };
}

/**
 * The row's chips in PRIORITY order — deliberately not the historical DOM order, which put
 * the CV spread above minority recall. Recall is the risk-bearing number, so under
 * intermediate's cut of 3 it must land above the fold; CV is a methodology stat with a
 * fuller home in Q2. Same reasoning as the hero's tile ordering.
 */
function buildChips(
  candidate: CandidateResult,
  card: ModelCard,
  delta: number | null,
): RowChip[] {
  const cv = candidate.cvVariation;
  const recall = card.minorityClassRecall;

  return [
    ...(delta != null
      ? [
          {
            key: "delta",
            label: "vs baseline",
            value: `${delta >= 0 ? "+" : "−"}${Math.abs(delta).toFixed(3)}`,
            kind: "delta" as const,
            band: deltaBand(delta),
            tone: delta < 0 ? ("bad" as const) : undefined,
          },
        ]
      : []),
    ...(recall
      ? [
          {
            key: "recall",
            label: `“${recall.classLabel}” recall`,
            value: `${Math.round(recall.recall * 100)}%`,
            kind: "recall" as const,
            band: recallBand(recall.recall),
            tone: recall.recall < 0.5 ? ("bad" as const) : undefined,
          },
        ]
      : []),
    ...(cv
      ? [
          {
            key: "cv",
            label: "CV mean ± sd",
            value: `${cv.mean.toFixed(3)} ± ${cv.std.toFixed(3)}`,
            kind: "cv" as const,
            band: cvBand(cv.mean, cv.std),
          },
        ]
      : []),
    // Secondary metrics the user chose in Setup — reported for context, they did not
    // decide the winner, so they carry no gloss and sort last.
    ...Object.entries(candidate.secondaryMetrics).map(([id, value]) => ({
      key: `sec-${id}`,
      label: metricLabel(id),
      value: value.toFixed(3),
      kind: "secondary" as const,
      band: null,
    })),
  ];
}

/** Layer 3: the chips, split by tier, with the nested disclosure when any are deferred. */
function RowNumbers({
  chips,
  tier,
  detailId,
  modelLabel,
}: {
  chips: RowChip[];
  tier: MlExpertise;
  detailId: string;
  modelLabel: string;
}) {
  const [open, setOpen] = useState(false);

  const cut = CHIP_CUT[tier];
  const shown = chips.slice(0, cut);
  const hidden = chips.slice(cut);
  const render = renderChip(tier);

  // Advanced, and any run too thin to reach the cut, get the plain single group — never a
  // toggle revealing nothing. Identical DOM to the pre-disclosure row in those cases.
  if (hidden.length === 0) return <div className="rr-row-chips">{shown.map(render)}</div>;

  return (
    <>
      {/* Skipped entirely when the cut is 0 (beginner), so no empty flex row is left behind. */}
      {shown.length > 0 && <div className="rr-row-chips">{shown.map(render)}</div>}
      <div className="rr-row-numbers">
        <button
          type="button"
          className="rr-chip-disclosure"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => {
            const next = !open;
            setOpen(next);
            // Expand only — a collapse is not a disclosure and would double-count.
            if (next) {
              emit(
                "subview.opened",
                { subview: "model_numbers", model: modelLabel, tier },
                { stage: "run" },
              );
            }
          }}
        >
          <span className={"rr-stat-caret" + (open ? " open" : "")}>
            <Icon name="chevron-down" size={13} />
          </span>
          {open
            ? CHIP_TOGGLE_LABEL[tier].hide
            : `${CHIP_TOGGLE_LABEL[tier].show} (${hidden.length})`}
        </button>
      </div>
      {/* `hidden` rather than a conditional render, so aria-controls always resolves to a
          real element. Needs .rr-row-chips[hidden] in the CSS — display:flex beats the
          user-agent [hidden] rule. */}
      <div id={detailId} className="rr-row-chips" hidden={!open}>
        {hidden.map(render)}
      </div>
    </>
  );
}

/* ----------------------------------------------------------- expansion --- */

/** Layers 2 + 3: the candidate's review prose, then its chips. */
function CandidateExpansion({
  runId,
  candidate,
  report,
  tier,
}: {
  runId: string;
  candidate: CandidateResult;
  report: ModelReport;
  tier: MlExpertise;
}) {
  const { data: card, isLoading, isError } = useCandidateCard(runId, candidate);

  if (isLoading) return <div className="rr-row-detail muted">Loading this model’s numbers…</div>;
  if (isError || !card) {
    return <div className="rr-row-detail muted">Could not load this model’s review.</div>;
  }

  // Baseline: the floor explanation only. It has no uplift, no recall and no spread to
  // state, so it keeps the Model Card's own wording and gets neither prose nor chips.
  if (candidate.isBaseline) {
    return (
      <div className="rr-row-detail">
        <p>
          <strong>{card.verdict.headline}</strong> {card.verdict.explanation}
        </p>
      </div>
    );
  }

  // Signed IMPROVEMENT over the baseline, not raw arithmetic: for an error metric
  // (rmse/mae) a LOWER value is better, so a better model must still read as a positive
  // delta. `worse` flips the subtraction so the sign always means "better than baseline".
  const worse = lowerIsBetter(report.primaryMetricName);
  const delta =
    candidate.primaryMetricValue != null
      ? worse
        ? report.baselineMetricValue - candidate.primaryMetricValue
        : candidate.primaryMetricValue - report.baselineMetricValue
      : null;

  const facts: RowProseFacts = {
    delta,
    score: candidate.primaryMetricValue?.toFixed(3) ?? "—",
    metricName: metricLabel(report.primaryMetricName),
    minority: card.minorityClassRecall,
    cv: candidate.cvVariation ?? null,
    isBaseline: false,
  };
  const prose = rowProse(tier, facts);

  return (
    <div className="rr-row-detail">
      {prose && <p className="rr-row-prose">{prose}</p>}
      <RowNumbers
        chips={buildChips(candidate, card, delta)}
        tier={tier}
        detailId={`rr-chips-${candidate.id}`}
        modelLabel={candidate.modelLabel}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- page --- */

export function Leaderboard({
  runId,
  report,
  candidates,
  winnerCard,
  tier,
  metricNameLabel,
}: {
  runId: string;
  report: ModelReport;
  candidates: CandidateResult[];
  winnerCard: ModelCard | null;
  tier: MlExpertise;
  metricNameLabel: string;
}) {
  const winner = candidates.find((c) => c.isSelected) ?? null;

  // Ranked rows: successful by rank, failed last (same ordering the old Leaderboard used).
  const ordered = candidates.slice().sort((a, b) => {
    if (a.failed !== b.failed) return a.failed ? 1 : -1;
    return (a.rank ?? 99) - (b.rank ?? 99);
  });

  const [openId, setOpenId] = useState<string | null>(winner?.id ?? null);
  const toggleRow = (c: CandidateResult) => {
    if (c.failed) return;
    setOpenId((cur) => {
      const next = cur === c.id ? null : c.id;
      if (next) {
        emit("subview.opened", { subview: "model_review", model: c.modelLabel }, { stage: "run" });
      }
      return next;
    });
  };

  const worse = lowerIsBetter(report.primaryMetricName);

  return (
    <div className="card rr-leaderboard">
      <div className="rr-leaderboard-head">
        Model leaderboard{" "}
        <span className="muted small">
          · {metricNameLabel} on hold-out · click a row for its review
        </span>
      </div>
      {ordered.map((c, i) => {
        // Direction-corrected uplift, for the advanced pill's delta suffix.
        const rowDelta =
          c.primaryMetricValue != null
            ? worse
              ? report.baselineMetricValue - c.primaryMetricValue
              : c.primaryMetricValue - report.baselineMetricValue
            : null;
        const badge = badgeFor(c, report, winnerCard, tier, rowDelta);
        const open = openId === c.id;
        return (
          <div className="rr-row-wrap" key={c.id + i}>
            <button
              type="button"
              className={"rr-row" + (open ? " open" : "") + (c.failed ? " failed" : "")}
              aria-expanded={open}
              onClick={() => toggleRow(c)}
            >
              <span className="rr-row-rank mono">{c.failed ? "—" : "#" + (c.rank ?? i + 1)}</span>
              <span className="rr-row-name mono">
                {c.modelLabel}
                {c.isBaseline ? <span className="muted small"> · baseline</span> : null}
              </span>
              {badge && <span className={"rr-row-badge " + badge.cls}>{badge.text}</span>}
              <span className="rr-row-score mono">
                {c.failed || c.primaryMetricValue == null ? "—" : c.primaryMetricValue.toFixed(3)}
              </span>
              <span className="rr-row-chev">{c.failed ? "" : open ? "▾" : "▸"}</span>
            </button>
            {c.failed && c.error && <div className="rr-row-detail muted small mono">{c.error}</div>}
            {/* Rendered as a SIBLING of the row button, never inside it — the nested
                "Show the numbers" toggle below would otherwise be a button in a button. */}
            {open && !c.failed && (
              <CandidateExpansion runId={runId} candidate={c} report={report} tier={tier} />
            )}
          </div>
        );
      })}
    </div>
  );
}
