/**
 * ExploreView — the per-file data-exploration report, ported from
 * web-prototype/explore-view.jsx. Reads `?file=<name>`, resolves the fixture +
 * synthesizes rows via the mock backend, derives the file-level quality model,
 * and renders four narrated tabs inside the app shell:
 *
 *   (a) Overview       — stat tiles, "Columns in this file" grid, and the
 *                        Missing-/Outliers-by-Attribute ranked lists. The
 *                        cross-file banner replaces the class chart on non-target
 *                        files.
 *   (b) Data Preview   — Sample / Rows with Missing / Rows with Outliers, each
 *                        capped at 10 rows, with an em-dash legend.
 *   (c) Visualization  — prose-first per-column cards + per-card missing/outliers
 *                        chips.
 *   (d) Technical view — ML-treatment table, box plots, and the correlation
 *                        heatmap (the EDA checklist's "relationships" surface).
 *
 * Drill-down modals (tiles + columns) and the "ask a follow-up in chat" pills
 * are wired through the UI store rather than the prototype's window globals.
 */
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { QueryBoundary } from "@/components/QueryBoundary";
import { Modal } from "@/components/Modal";
import { TabStrip, type TabDef } from "@/components/TabStrip";
import type { AttributeSummary } from "@/api/datasets";
import type { EdaItemKey } from "@/api/edaChecklists";
import type { OverallFamiliarity } from "@/api/datasetFamiliarity";
import type { Fixture, PreviewRow } from "@/api/types";
import { maybeResendChecklist } from "@/features/assistant/resendChecklist";
import { FamiliarityStep } from "@/features/upload/FamiliarityStep";
import { useDatasetFamiliarity } from "@/features/upload/useDatasetFamiliarity";
import { emit } from "@/lib/telemetryClient";
import { useStageTransition } from "@/features/workflow/useStageTransition";
import { useEdaChecklistStore } from "@/store/edaChecklistStore";
import { useWorkflowStore } from "@/store/workflowStore";

import { ColumnModal } from "./ColumnModal";
import { CrossFileBanner, OverviewTab } from "./OverviewTab";
import { DataPreviewTab } from "./DataPreviewTab";
import { TechnicalView } from "./TechnicalView";
import { VisualizationTab } from "./VisualizationTab";
import { resolveTarget, type QualityModel, type TargetCtx } from "./explore-stats";
import { useExploreColumnNarratives } from "./useExploreColumnNarratives";
import { useExploreData } from "./useExploreData";
import { useExploreQuestions } from "./useExploreQuestions";

type TabId = "overview" | "preview" | "visualization" | "technical";

const TABS: TabDef<TabId>[] = [
  { id: "overview", label: "Overview" },
  { id: "preview", label: "Inspect" },
  { id: "visualization", label: "Visualization" },
  { id: "technical", label: "Relationships" },
];

function isTabId(value: string | null): value is TabId {
  return (
    value === "overview" ||
    value === "preview" ||
    value === "visualization" ||
    value === "technical"
  );
}

/** Which EDA checklist question each tab visit answers. */
const TAB_TO_EDA_ITEM: Record<TabId, EdaItemKey> = {
  overview: "contents",
  preview: "trust",
  visualization: "fields",
  technical: "relationships",
};


// ── Loaded report (fixture + rows + quality resolved) ────────────────
interface ExploreReportProps {
  fileName: string;
  fixture: Fixture;
  rows: PreviewRow[];
  quality: QualityModel;
  targetCtx: TargetCtx;
  /** Real backend dataset id of the viewed file (undefined for mock fixtures). */
  datasetId: string | undefined;
  /** Full-dataset per-attribute summary (real uploads); undefined for mocks. */
  summary?: AttributeSummary[];
}

function ExploreReport({
  fileName,
  fixture,
  rows,
  quality,
  targetCtx,
  datasetId,
  summary,
}: ExploreReportProps) {
  // The URL is the tab source of truth (`?tab=`), so the EDA checklist card can
  // deep-link straight to a tab; missing/unknown values land on Overview.
  // Legacy fallback: before the Technical view was its own tab, the
  // relationships deep-link was `tab=visualization&tech=1` — a stale URL from
  // browser history still lands on the Technical tab.
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  const activeTab: TabId = isTabId(tabParam)
    ? tabParam === "visualization" && params.get("tech") === "1"
      ? "technical"
      : tabParam
    : "overview";
  const setActiveTab = (id: TabId): void => {
    setParams(
      (p) => {
        p.set("tab", id);
        p.delete("tech"); // wash out the legacy deep-link flag
        return p;
      },
      { replace: true },
    );
  };
  const [openColIdx, setOpenColIdx] = useState<number | null>(null);

  // Visiting a tab answers its checklist question. Fires for the default
  // Overview landing too; markVisited only transitions once per item, and a
  // real transition triggers the buried-card re-send check in the chat panel.
  useEffect(() => {
    if (!datasetId) return;
    if (useEdaChecklistStore.getState().markVisited(datasetId, TAB_TO_EDA_ITEM[activeTab])) {
      maybeResendChecklist(datasetId);
    }
  }, [datasetId, activeTab]);

  // LLM-generated, dataset-grounded follow-up questions (one fetch per dataset,
  // cached). Falls back to empty groups for mock files or when the assistant is
  // unavailable, so the pills simply don't render rather than showing stale copy.
  // ``isLoading`` (not ``isPending``) is the right skeleton signal: both queries are
  // enabled-gated (mock files have no datasetId; narratives wait on the familiarity
  // answer), and a DISABLED query stays pending forever — which would strand a
  // skeleton on screen. isLoading is pending && fetching, so it's false until a fetch
  // is genuinely in flight.
  const questionsQuery = useExploreQuestions(fileName);
  const questions = questionsQuery.data;
  const questionsLoading = questionsQuery.isLoading;
  const columnQuestions = questions?.columns ?? {};
  const tileQuestions = questions?.tiles ?? {};

  // LLM-generated, tone-adjusted column descriptions (one fetch per dataset,
  // cached alongside the follow-up questions).
  const narrativesQuery = useExploreColumnNarratives(fileName);
  const narratives = narrativesQuery.data;
  const narrativeLoading = narrativesQuery.isLoading;
  const columnDescriptions = narratives?.descriptions ?? {};

  const openColumnByName = (name: string): void => {
    const idx = fixture.columns.findIndex((c) => c.name === name);
    if (idx >= 0) setOpenColIdx(idx);
  };

  let body;
  if (activeTab === "overview") {
    body = (
      <OverviewTab
        fixture={fixture}
        quality={quality}
        targetCtx={targetCtx}
        tileQuestions={tileQuestions}
        onOpenColumn={(idx) => setOpenColIdx(idx)}
        onJumpToColumn={openColumnByName}
      />
    );
  } else if (activeTab === "preview") {
    body = (
      <div role="tabpanel" className="xp-tabpanel">
        {!targetCtx.resolvable && <CrossFileBanner targetCtx={targetCtx} />}
        <DataPreviewTab fixture={fixture} rows={rows} quality={quality} datasetId={datasetId} />
      </div>
    );
  } else if (activeTab === "visualization") {
    body = (
      <div role="tabpanel" className="xp-tabpanel">
        {!targetCtx.resolvable && <CrossFileBanner targetCtx={targetCtx} />}
        <VisualizationTab
          fixture={fixture}
          rows={rows}
          quality={quality}
          targetCtx={targetCtx}
          summary={summary}
          datasetId={datasetId}
        />
      </div>
    );
  } else {
    body = (
      <div role="tabpanel" className="xp-tabpanel">
        {!targetCtx.resolvable && <CrossFileBanner targetCtx={targetCtx} />}
        <TechnicalView fixture={fixture} rows={rows} targetCtx={targetCtx} />
      </div>
    );
  }

  return (
    <div className="xp-root">
      <div className="xp-eyebrow">
        {"Exploring · "}
        <span className="mono">{fileName}</span>
      </div>
      <h1 className="xp-h1">
        {"Here’s what’s in "}
        <code>{fileName}</code>
        {"."}
      </h1>
      <p className="xp-sub">
        A quick look at each column. It&apos;s only a preview and your data won&apos;t change.
      </p>

      <TabStrip tabs={TABS} active={activeTab} onChange={setActiveTab} ariaLabel="Explore views" />
      {body}

      {openColIdx != null && (
        <ColumnModal
          col={fixture.columns[openColIdx]}
          colIndex={openColIdx}
          fixture={fixture}
          rows={rows}
          targetCtx={targetCtx}
          quality={quality}
          summary={summary?.find((a) => a.name === fixture.columns[openColIdx].name)}
          datasetId={datasetId}
          questions={columnQuestions[fixture.columns[openColIdx].name]}
          questionsLoading={questionsLoading}
          narrative={columnDescriptions[fixture.columns[openColIdx].name]}
          narrativeLoading={narrativeLoading}
          onClose={() => setOpenColIdx(null)}
        />
      )}
    </div>
  );
}

export function ExploreView() {
  const [params] = useSearchParams();
  const fileName = params.get("file") ?? "";
  const navigate = useNavigate();
  const goToStage = useStageTransition();
  const { projectId } = useParams();
  const targetKey = useWorkflowStore((s) => s.targetCol);
  // The viewed file's real backend dataset id (undefined for mock fixtures) —
  // the key the EDA checklist tracks check-off progress under.
  const datasetId = useWorkflowStore(
    (s) => s.files.find((f) => f.name === fileName)?.datasetId,
  );

  // Telemetry: the Explore subview was opened (once per file).
  useEffect(() => {
    if (fileName) emit("subview.opened", { subview: "explore", fileName }, { stage: "upload" });
  }, [fileName]);

  const query = useExploreData(fileName);

  // Normally Upload's blocking modal guarantees familiarity is answered before
  // Explore is ever reached (UploadStage awaits the flush before navigating).
  // But Explore can also be reached directly — back button, deep link, page
  // refresh — bypassing that. Re-show the same required modal here so the
  // explore-questions/narratives generation (which reads this dataset's
  // familiarity server-side) is never triggered before it's answered.
  const familiarityApi = useDatasetFamiliarity(datasetId);
  const [pendingFamiliarity, setPendingFamiliarity] = useState<OverallFamiliarity | null>(null);
  const [pendingNote, setPendingNote] = useState("");
  // `flush` (not `persist`) — awaited so the write is guaranteed to land
  // before the modal closes and the gated queries below are allowed to fire.
  const [familiaritySubmitting, setFamiliaritySubmitting] = useState(false);
  const [familiarityAnswered, setFamiliarityAnswered] = useState(false);
  useEffect(() => {
    setPendingFamiliarity(null);
    setPendingNote("");
    setFamiliarityAnswered(false);
  }, [datasetId]);
  const showFamiliarityModal =
    !!datasetId && familiarityApi.checked && familiarityApi.existing === null && !familiarityAnswered;
  const submitFamiliarity = async () => {
    if (!pendingFamiliarity) return;
    setFamiliaritySubmitting(true);
    try {
      await familiarityApi.flush({
        overallFamiliarity: pendingFamiliarity,
        familiarityNote: pendingNote.trim() || undefined,
      });
      setFamiliarityAnswered(true);
    } catch (err) {
      console.warn("dataset-familiarity flush failed", err);
    } finally {
      setFamiliaritySubmitting(false);
    }
  };

  // Top nav row: back to Upload on the left, and — once there's a real uploaded
  // dataset to carry forward — a primary Continue to Domain on the right. The
  // forward move is the real Stage 1→2 transition (telemetry + server progress),
  // so it goes through goToStage, not a raw navigate. Hidden for mock fixtures and
  // the no-file state, which have no dataset to advance with.
  const navRow = (
    <div
      style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}
    >
      <button className="btn btn-sm" onClick={() => navigate(`/projects/${projectId}/upload`)}>
        ← Back to Upload
      </button>
      {datasetId && (
        <button className="btn btn-sm btn-primary" onClick={() => goToStage(2)}>
          Continue to Domain →
        </button>
      )}
    </div>
  );

  // Graceful "no file" / "file not found" state — never crash on a bad ?file=.
  if (!fileName) {
    return (
      <div>
        {navRow}
        <div className="explore-note">
          No file selected, or the dataset could not be loaded. Go back to Upload and choose a file.
        </div>
      </div>
    );
  }

  return (
    <div>
      {navRow}
      {showFamiliarityModal && (
        <Modal
          titleId="explore-familiarity-modal-title"
          title="Your familiarity with this file"
          onClose={() => {}}
          dismissable={false}
          footer={
            <div className="modal-footer">
              <button
                className="btn btn-primary"
                disabled={!pendingFamiliarity || familiaritySubmitting}
                onClick={() => void submitFamiliarity()}
              >
                {familiaritySubmitting ? "Saving…" : "Submit"}
              </button>
            </div>
          }
        >
          <div className="modal-body">
            <FamiliarityStep
              overallFamiliarity={pendingFamiliarity}
              onChangeOverall={setPendingFamiliarity}
              familiarityNote={pendingNote}
              onChangeNote={setPendingNote}
              fileName={fileName}
            />
          </div>
        </Modal>
      )}
      <QueryBoundary
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        data={query.data}
        loading={<div className="explore-note">Loading this file’s data…</div>}
        onRetry={() => void query.refetch()}
      >
        {(data) => (
          <ExploreReport
            fileName={fileName}
            fixture={data.fixture}
            rows={data.rows}
            quality={data.quality}
            targetCtx={resolveTarget(data.fixture, targetKey)}
            datasetId={datasetId}
            summary={data.summary}
          />
        )}
      </QueryBoundary>
    </div>
  );
}
