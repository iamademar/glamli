/**
 * Stage 3 — Setup (experiment review). A hero sits above a two-column split. The
 * supervised branch shows only the "Experiment settings" card (the 3 decisions still
 * editable: preprocessing, model comparison, evaluation) next to the review sidebar
 * with the Experiment Planner's plan. The clustering branch instead renders the
 * numbered "Experiment diagram" pipeline (clicking a column chip or the new-column
 * step opens an explainer modal) next to a lighter sidebar. The ask-the-assistant button
 * seeds the chat composer ("Ask about this experiment plan" on the supervised branch,
 * "Ask about this setup" on the clustering one, whose rail has no plan); "Looks right —
 * continue" both confirms the plan (supervised) and advances to Run.
 */
import { useState } from "react";

import { useStageTransition } from "@/features/workflow/useStageTransition";
import { useSchema } from "@/store/useSchema";
import { useUiStore } from "@/store/uiStore";
import { useWorkflowStore } from "@/store/workflowStore";
import { inferTaskType } from "@/mocks/infer";

import { ClusterSidebar } from "./ClusterSidebar";
import { buildFlatCols, buildInputGroups, buildTypeGroups, type SetupColumn } from "./columns";
import { EvaluationModal } from "./EvaluationModal";
import { ExperimentSettingsCard } from "./ExperimentSettingsCard";
import { FeatureExplainerModal } from "./FeatureExplainerModal";
import { useFeatureExplanations } from "./useFeatureExplanations";
import { GroupColumnModal } from "./GroupColumnModal";
import {
  evaluationSummary,
  metricLabel,
  modelsSummary,
  preprocessingSummary,
} from "./planLabels";
import { MetricModal } from "./MetricModal";
import { ModelExplainerModal } from "./ModelExplainerModal";
import { ModelModal } from "./ModelModal";
import { PlanSidebar } from "./PlanSidebar";
import { PreprocessingModal } from "./PreprocessingModal";
import { SetupPipeline } from "./SetupPipeline";
import { useSetupPlan } from "./useSetupPlan";

const CLUSTER_N = 4; // §0.5 / §3.2 — system picks silently for v1.

interface FeatureModalState {
  col: SetupColumn;
  colIndex: number;
}

export function SetupStage() {
  const goToStage = useStageTransition();

  const schema = useSchema();
  const files = useWorkflowStore((s) => s.files);
  const targetCol = useWorkflowStore((s) => s.targetCol);
  const taskType = useWorkflowStore((s) => s.taskType);
  // Columns the user dropped from the model on Domain. They are not inputs here either:
  // the executor bakes them into a WEKA Remove filter, so showing or counting them would
  // overstate what the model actually learns from.
  const excludedCols = useWorkflowStore((s) => s.excludedCols);
  const seedComposer = useUiStore((s) => s.seedComposer);

  // Real-only: the single real uploaded dataset drives the experiment plan (same
  // derivation DomainStage uses). The plan gates the Continue-to-Run button.
  const realFile = files.find((f) => f.datasetId && f.status === "parsed");
  const {
    plan,
    confirmed,
    confirming,
    loading: planLoading,
    error: planError,
    confirmError,
    retry: retryPlan,
    confirm,
    updatePreprocessing,
    updateModels,
    updateEvaluation,
    updateMetrics,
  } = useSetupPlan(realFile?.datasetId);
  // Batch-fetch the LLM per-feature explanations once on Setup mount; the feature modal
  // reads the one for the clicked column, falling back to its static copy if absent.
  const { data: featureExplanations } = useFeatureExplanations(realFile?.datasetId);

  // Model-explainer modal — clustering branch only (no plan to edit there); the MODEL
  // step opens it to explain what the grouping models do.
  const [modelModalOpen, setModelModalOpen] = useState(false);
  // Model-editor modal — supervised, opened from the step-4 pipeline card. Lets the user
  // add/remove candidate models; saving persists a new unconfirmed plan version.
  const [modelEditorOpen, setModelEditorOpen] = useState(false);
  // Per-feature explainer modal (opened by clicking a column chip).
  const [featureModal, setFeatureModal] = useState<FeatureModalState | null>(null);
  // Group-column explainer modal (clustering branch only).
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  // Preprocessing editor modal — supervised, opened from the step-3 pipeline card.
  const [preprocessingModalOpen, setPreprocessingModalOpen] = useState(false);
  // Evaluation editor modal — supervised, opened from the step-5 pipeline card.
  const [evaluationModalOpen, setEvaluationModalOpen] = useState(false);
  // Metric editor modal — supervised, opened from the "what best means" pipeline card.
  const [metricModalOpen, setMetricModalOpen] = useState(false);

  // Build a flat column list with role + key, mirroring the structure used on
  // Domain so target keys round-trip across stages.
  const flatCols = buildFlatCols(schema);

  // Open the per-feature explainer for a clicked column chip; colIndex mirrors the
  // flat-column ordering the modal's treatment derivation expects.
  const openFeatureModal = (col: SetupColumn) => {
    setFeatureModal({ col, colIndex: flatCols.findIndex((fc) => fc.key === col.key) });
  };

  if (flatCols.length === 0) {
    return (
      <div>
        <div className="stage-eyebrow">Stage 3 of 5</div>
        <h1 className="stage-title">Review the experiment GLAMLI prepared.</h1>
        <p className="stage-lede">No data uploaded yet — go back to Upload to add a CSV.</p>
      </div>
    );
  }

  // ---- Clustering branch ----
  if (taskType === "clustering") {
    // Row noun for the demo (§5.3) — "customers" if a customer_* column exists
    // in the schema, "rows" otherwise.
    const allColNames = flatCols.map((c) => c.name);
    const isCustomerShaped = allColNames.some((n) => /^customer[_]?/i.test(n));
    const rowNoun = isCustomerShaped ? "your customers" : "your rows";

    // Build the input columns using ALL columns — no target removed (clustering has none),
    // but still minus the user's exclusions — then regroup by type.
    const cInputCols = buildInputGroups(schema, files, null, excludedCols).flatMap(
      (g) => g.cols,
    );
    const cTypeGroups = buildTypeGroups(cInputCols);

    // "Ask about this setup": the clustering counterpart to the supervised explain()
    // below. No plan rows — this branch has no experiment plan to describe.
    const cExplain = () => {
      const used = cInputCols.map((c) => c.name).join(", ");
      seedComposer(
        `The current setup will use the columns: ${used}\n\n` +
          `to sort ${rowNoun} into ${CLUSTER_N} groups.\n\n` +
          `Here's my question: `,
      );
    };

    return (
      <div>
        <div className="stage-eyebrow">Experiment review</div>
        <h1 className="stage-title">Review the experiment GLAMLI prepared.</h1>
        <p className="stage-lede">
          The diagram shows the grouping setup at a high level. Inspect the input columns when you
          need to, but the main decision is whether this setup looks right.
        </p>

        <div className="setup-split">
          <div className="setup-main">
            <SetupPipeline
              tiles={[
                { value: schema.rows.toLocaleString(), label: "rows" },
                { value: String(schema.cols), label: "columns" },
                { value: String(cInputCols.length), label: "inputs" },
              ]}
              typeGroups={cTypeGroups}
              statusPill={`${cInputCols.length} inputs → add a group column`}
              rowNoun={rowNoun}
              onChipClick={openFeatureModal}
              onNewColumnClick={() => setGroupModalOpen(true)}
            />
          </div>

          <aside className="setup-rail">
            <ClusterSidebar
              rowNoun={rowNoun}
              inputCount={cInputCols.length}
              clusterCount={CLUSTER_N}
              onSomethingOff={cExplain}
              onContinue={() => goToStage(4)}
            />
          </aside>
        </div>

        {/* Per-feature explainer modal (re-used; no target on this branch). */}
        {featureModal && (
          <FeatureExplainerModal
            col={featureModal.col}
            colIndex={featureModal.colIndex}
            isTarget={false}
            targetName={null}
            inputNames={cInputCols.map((c) => c.name)}
            explanation={featureExplanations?.explanations[featureModal.col.name] ?? null}
            onAsk={(text) => seedComposer(text)}
            onClose={() => setFeatureModal(null)}
          />
        )}

        {/* "What's in the group column?" explainer */}
        {groupModalOpen && (
          <GroupColumnModal
            rowNoun={rowNoun}
            inputCols={cInputCols}
            onAsk={(text) => seedComposer(text)}
            onClose={() => setGroupModalOpen(false)}
          />
        )}
      </div>
    );
  }

  // ---- Supervised branch ----
  const targetEntry = flatCols.find((c) => c.key === targetCol) || flatCols[flatCols.length - 1];
  const inputCols = flatCols.filter(
    (c) => c.key !== targetEntry.key && c.role !== "joinKey" && !excludedCols.includes(c.key),
  );
  const currentTask = inferTaskType(targetEntry, taskType);

  // "Ask about this experiment plan": seed the composer with the plan spelled out — the
  // columns named (not counted, which the assistant can't reason about) plus the same
  // three rows the rail shows — so the user only has to append their question.
  const explain = () => {
    const used = inputCols.map((c) => c.name).join(", ");
    // Strip each helper's trailing period so they read as labelled rows rather than
    // sentences — the same treatment PlanSidebar gives evaluationSummary.
    const row = (s: string) => s.replace(/\.$/, "");
    // The plan is null while it's still loading, and after a failed generation — the ask
    // button renders in both states, so fall back to the framing alone rather than
    // emitting empty "Preprocessing:" rows.
    const planLines = plan
      ? "\n\n" +
        `Preprocessing: ${row(preprocessingSummary(plan.preprocessingSteps))}\n` +
        `Models: ${row(modelsSummary(plan.candidateModelIds))}\n` +
        `Evaluation: ${row(evaluationSummary(plan))}` +
        (plan.primaryMetric ? `, scored on ${metricLabel(plan.primaryMetric)}` : "")
      : "";
    seedComposer(
      `The current experiment plan will use the columns: ${used}\n\n` +
        `to predict ${targetEntry.name}.` +
        planLines +
        `\n\nHere's my question: `,
    );
  };

  // Merged Confirm+Continue: confirm the plan (fires experiment.plan_confirmed and
  // flips the Run gate), and only advance if it landed. An already-confirmed plan
  // just navigates. A failed confirm keeps the user here with an error shown.
  const onContinue = () => {
    if (confirmed) {
      goToStage(4);
      return;
    }
    void confirm().then((ok) => {
      if (ok) goToStage(4);
    });
  };

  return (
    <div>
      <div className="stage-eyebrow">Experiment review</div>
      <h1 className="stage-title">Review the experiment GLAMLI prepared.</h1>

      <div className="setup-split">
        <div className="setup-main">
          <ExperimentSettingsCard
            plan={plan}
            statusPill={`${inputCols.length} inputs → predict ${targetEntry.name}`}
            // Supervised: the model step opens the EDITOR (add/remove candidate models),
            // mirroring the preprocessing step. The read-only explainer stays available on
            // the clustering branch, which has no plan to edit.
            onModelClick={() => setModelEditorOpen(true)}
            onPreprocessingClick={() => setPreprocessingModalOpen(true)}
            onEvaluationClick={() => setEvaluationModalOpen(true)}
            onMetricClick={() => setMetricModalOpen(true)}
          />
        </div>

        <aside className="setup-rail">
          <PlanSidebar
            plan={plan}
            loading={planLoading}
            error={planError}
            onRetry={retryPlan}
            confirming={confirming}
            confirmError={confirmError}
            targetName={targetEntry.name}
            taskKind={currentTask.kind}
            targetType={targetEntry.type}
            onSomethingOff={explain}
            onContinue={onContinue}
          />
        </aside>
      </div>

      {/* Model-explainer modal */}
      {modelModalOpen && (
        <ModelExplainerModal
          schema={schema}
          targetEntry={targetEntry}
          task={currentTask}
          rowNoun="customers"
          onAsk={(text) => seedComposer(text)}
          onClose={() => setModelModalOpen(false)}
        />
      )}

      {/* Preprocessing editor — opened from the step-3 pipeline card. Saving persists a
          new unconfirmed plan version, so the sidebar returns to a Confirm state. */}
      {preprocessingModalOpen && plan && (
        <PreprocessingModal
          plan={plan}
          datasetName={realFile?.name}
          onSave={updatePreprocessing}
          onClose={() => setPreprocessingModalOpen(false)}
        />
      )}

      {/* Model editor — opened from the step-4 pipeline card. Saving persists a new
          unconfirmed plan version, so the sidebar returns to a Confirm state. */}
      {modelEditorOpen && plan && (
        <ModelModal
          plan={plan}
          onSave={updateModels}
          onClose={() => setModelEditorOpen(false)}
        />
      )}

      {/* Evaluation editor — opened from the step-5 pipeline card. Saving persists a new
          unconfirmed plan version, so the sidebar returns to a Confirm state. */}
      {evaluationModalOpen && plan && (
        <EvaluationModal
          plan={plan}
          onSave={updateEvaluation}
          onClose={() => setEvaluationModalOpen(false)}
        />
      )}

      {/* Metric editor — opened from the "what best means" pipeline card. Saving persists
          a new unconfirmed plan version, so the sidebar returns to a Confirm state. */}
      {metricModalOpen && plan && (
        <MetricModal
          plan={plan}
          onSave={updateMetrics}
          onClose={() => setMetricModalOpen(false)}
        />
      )}
    </div>
  );
}
