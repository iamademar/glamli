/**
 * Stage 3 (Setup) review sidebar for supervised tasks — the "Proposed experiment
 * plan" panel. Presents the main decision to confirm (predict the target using the
 * other columns). The preprocessing / models / evaluation detail lives in the left
 * "Experiment settings" card (ExperimentSettingsCard); this rail holds the decision +
 * the advance actions. Presentational — all state comes from props; the pinned
 * actions + Continue semantics live in ReviewSidebar.
 */
import type { ReactNode } from "react";

import { Icon } from "@/components/Icon";
import type { ColumnType, ExperimentPlan, TaskInfo } from "@/api/types";

import { evaluationSummary, modelsCountSummary, preprocessingCurrentSetting } from "./planLabels";
import { ReviewSidebar } from "./ReviewSidebar";

// Plain-language labels for the approved semantic model ids (master §5.4). The
// agent only emits these ids; we never surface raw WEKA class names. Kept here (not
// in planLabels.ts) because modelLabel is the sidebar's public export.
const MODEL_LABELS: Record<string, string> = {
  baseline: "Baseline (simple reference model)",
  interpretable_tree: "Decision tree (easy to read)",
  linear_model: "Linear model",
  ensemble: "Ensemble (many trees combined)",
};

export function modelLabel(id: string): string {
  return MODEL_LABELS[id] ?? id;
}

/** The one-line decision sentence, keyed on task kind + target type (mirrors Domain's
 *  SummaryRail; kept local so the two features don't couple). */
function planSentence(
  kind: TaskInfo["kind"],
  targetType: ColumnType | null,
  targetName: string,
): ReactNode {
  const target = <strong className="mono">{targetName}</strong>;
  if (kind === "regression") {
    return <>The model will learn from your other columns to predict the value of {target}.</>;
  }
  if (kind === "multiclass" || targetType === "categorical") {
    return (
      <>The model will learn from your other columns to predict which category {target} falls into.</>
    );
  }
  return <>The model will learn from your other columns to predict whether {target} is yes or no.</>;
}

interface PlanSidebarProps {
  plan: ExperimentPlan | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  confirming: boolean;
  confirmError: string | null;
  targetName: string;
  taskKind: TaskInfo["kind"];
  targetType: ColumnType | null;
  onSomethingOff: () => void;
  onContinue: () => void;
}

export function PlanSidebar({
  plan,
  loading,
  error,
  onRetry,
  confirming,
  confirmError,
  targetName,
  taskKind,
  targetType,
  onSomethingOff,
  onContinue,
}: PlanSidebarProps) {
  // Propose failure — surface a retry inline instead of an empty panel that would
  // silently strand the user at a dead Run page.
  if (!plan && error) {
    return (
      <ReviewSidebar
        confirming={false}
        confirmError={null}
        continueDisabled
        continueTitle="Generate a plan to continue"
        askLabel="Ask about this experiment plan"
        onSomethingOff={onSomethingOff}
        onContinue={onContinue}
      >
        <div className="stage-eyebrow" style={{ color: "var(--danger)" }}>
          Couldn&apos;t generate an experiment plan
        </div>
        <p className="setup-plan-body" style={{ marginTop: 8 }}>
          {error}
        </p>
        <button className="btn btn-primary" onClick={onRetry}>
          <Icon name="refresh" size={13} /> Try again
        </button>
      </ReviewSidebar>
    );
  }

  // Loading, or no plan yet (e.g. no dataset) — skeleton, Continue disabled.
  if (!plan) {
    return (
      <ReviewSidebar
        confirming={false}
        confirmError={null}
        continueDisabled
        continueTitle={loading ? "Waiting for the experiment plan" : "Upload a dataset to continue"}
        askLabel="Ask about this experiment plan"
        onSomethingOff={onSomethingOff}
        onContinue={onContinue}
      >
        <div className="stage-eyebrow">Proposed experiment plan</div>
        <div className="skel" style={{ height: 24, width: "70%", margin: "10px 0" }} />
        <div className="skel" style={{ height: 14, width: "100%", marginBottom: 6 }} />
        <div className="skel" style={{ height: 14, width: "85%", marginBottom: 16 }} />
        <div className="skel" style={{ height: 74, width: "100%", marginBottom: 8 }} />
        <div className="skel" style={{ height: 46, width: "100%" }} />
      </ReviewSidebar>
    );
  }

  return (
    <ReviewSidebar
      className="dom-rail-card"
      confirming={confirming}
      confirmError={confirmError}
      continueDisabled={confirming}
      askLabel="Ask about this experiment plan"
      onSomethingOff={onSomethingOff}
      onContinue={onContinue}
    >
      <div className="stage-eyebrow">Proposed experiment plan</div>
      <h2 className="dom-summary-title">
        Predict <span className="mono">{targetName}</span> using the other columns
      </h2>
      <p className="dom-summary-body">{planSentence(taskKind, targetType, targetName)}</p>

      <div className="dom-summary-row">
        <span>Preprocessing</span>
        <span className="val">{preprocessingCurrentSetting(plan.preprocessingSteps)}</span>
      </div>
      <div className="dom-summary-row">
        <span>Models</span>
        <span className="val">{modelsCountSummary(plan.candidateModelIds)}</span>
      </div>
      <div className="dom-summary-row">
        <span>Evaluation</span>
        <span className="val">{evaluationSummary(plan).replace(/\.$/, "")}</span>
      </div>
    </ReviewSidebar>
  );
}
