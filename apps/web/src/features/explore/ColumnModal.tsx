/**
 * Column modal — wraps the Visualization-tab ColumnCard with a header and a
 * chat-pill row tailored to the column's kind + flags. Ported from the
 * prototype's ColumnModal.
 */
import type { AttributeSummary } from "@/api/datasets";
import type { ColumnNarrativeView } from "@/api/exploreColumnNarratives";
import type { Column, Fixture, PreviewRow } from "@/api/types";

import { ChatPills } from "./ChatPills";
import { ColumnCard } from "./ColumnCard";
import { DiscussInterpretationPill } from "./DiscussInterpretationPill";
import { ExploreModal } from "./ExploreModal";
import {
  classifyForColumn,
  type QualityModel,
  type TargetCtx,
} from "./explore-stats";

/** Status-dot colour per column kind — tracks the type badge in the header row. */
const DOT_COLOR: Record<string, string> = {
  category: "var(--accent)",
  numeric: "var(--text-3)",
  yesno: "var(--warn)",
  id: "var(--text-3)",
};

interface ColumnModalProps {
  col: Column;
  colIndex: number;
  fixture: Fixture;
  rows: PreviewRow[];
  targetCtx: TargetCtx;
  quality: QualityModel;
  /** Full-dataset summary for this column (real uploads); enables whole-file stats. */
  summary?: AttributeSummary;
  /** Real dataset id — enables the full-dataset histogram fetch. */
  datasetId?: string;
  /** LLM-generated follow-up questions for this column (empty if none). */
  questions: string[] | undefined;
  /** True while the follow-up questions are still being generated. */
  questionsLoading?: boolean;
  /** Provenance-split narrative for this column (absent if none generated). */
  narrative: ColumnNarrativeView | undefined;
  /** True while the column narrative is still being generated. */
  narrativeLoading?: boolean;
  onClose: () => void;
}

const GROUNDED_LABEL: Record<
  NonNullable<ColumnNarrativeView["groundedSource"]>,
  string
> = {
  dictionary: "From your data dictionary",
  values: "From this column's values",
};

export function ColumnModal({
  col,
  colIndex,
  fixture,
  rows,
  targetCtx,
  quality,
  summary,
  datasetId,
  questions,
  questionsLoading,
  narrative,
  narrativeLoading,
  onClose,
}: ColumnModalProps) {
  const grounded = narrative?.grounded?.trim();
  const theorized = narrative?.theorized?.trim();
  // Shimmer only while genuinely fetching AND nothing has arrived yet — a settled fetch
  // that produced no narrative still renders nothing (never a perpetual skeleton).
  const showNarrativeSkeleton = !!narrativeLoading && !grounded && !theorized;
  // Header badge + dot: classified through the SAME path ColumnCard uses (see
  // classifyForColumn) so the modal header and the card can't drift apart.
  const klass = classifyForColumn(col, colIndex, rows, fixture, summary);
  return (
    <ExploreModal onClose={onClose} ariaLabel={"Column details: " + col.name} wide>
      {/* Header row: ● kind dot + column name + type badge, all inline. */}
      <div className="xp-modal-head">
        <span
          className="xp-modal-dot"
          style={{ background: DOT_COLOR[klass.kind] ?? "var(--accent)" }}
          aria-hidden="true"
        />
        <h2
          className="xp-modal-title mono"
          style={{ fontFamily: "var(--font-mono)", fontSize: 19 }}
        >
          {col.name}
        </h2>
        <span className={"xp-chip " + klass.chipClass}>{klass.chip}</span>
      </div>
      {showNarrativeSkeleton && (
        <div
          className="xp-modal-narrative-loading"
          aria-busy="true"
          aria-label="Loading column description"
        >
          {/* Echoes the real blocks below (a source label + description lines) so the
              modal doesn't jump when the narrative lands. Deliberately does NOT reuse
              .xp-modal-grounded/.xp-modal-theorized — those mean "real content". */}
          <div className="skel" style={{ height: 10, width: "38%", marginBottom: 6 }} />
          <div className="skel" style={{ height: 13, width: "100%", marginBottom: 4 }} />
          <div className="skel" style={{ height: 13, width: "76%", marginBottom: 14 }} />
        </div>
      )}
      {grounded && narrative?.groundedSource && (
        <div className="xp-modal-grounded">
          <div className="xp-modal-source-label mono">
            {GROUNDED_LABEL[narrative.groundedSource]}
          </div>
          <p className="xp-modal-description">{grounded}</p>
        </div>
      )}
      <hr className="xp-modal-rule" />
      {/* Finding sentence + distribution bars. */}
      <div className="xp-modal-cardwrap">
        <ColumnCard
          col={col}
          colIndex={colIndex}
          rows={rows}
          fixture={fixture}
          targetCtx={targetCtx}
          quality={quality}
          summary={summary}
          datasetId={datasetId}
        />
      </div>
      {/* AI interpretation sits AFTER the chart (screenshot structure) — a guess, so it
          follows the data-backed bars rather than leading them. Copy unchanged. */}
      {theorized && (
        <div className="xp-modal-theorized">
          <div className="xp-modal-source-label mono">AI interpretation</div>
          <p className="xp-modal-description">{theorized}</p>
          {/* Default follow-up: always available whenever there's an interpretation to
              discuss, independent of the LLM-generated pills below. */}
          <DiscussInterpretationPill interpretation={theorized} onClose={onClose} />
        </div>
      )}
      <ChatPills questions={questions} loading={questionsLoading} onClose={onClose} />
    </ExploreModal>
  );
}
