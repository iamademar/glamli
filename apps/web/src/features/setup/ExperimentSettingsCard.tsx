/**
 * Stage 3 (Setup) "Experiment settings" card — supervised branch only. Only the
 * decisions the user can still change (preprocessing, model comparison, evaluation)
 * render here, each as a clickable row opening its editor modal. Replaces steps 3-5 of
 * the old SetupPipeline numbered pipeline with the flatter row layout from the design
 * refresh; steps 1/2/6 (file summary, input groups, target) now live in SetupDataCard.
 */
import { useId } from "react";

import type { ExperimentPlan } from "@/api/types";

import {
  activePresetLabel,
  evaluationSummary,
  isRecommendedEvaluationSelection,
  isRecommendedMetricSelection,
  isRecommendedSelection,
  metricCurrentSetting,
  modelsCountSummary,
  preprocessingCurrentSetting,
} from "./planLabels";

interface ExperimentSettingsCardProps {
  plan: ExperimentPlan | null;
  statusPill: string;
  onPreprocessingClick: () => void;
  onModelClick: () => void;
  onEvaluationClick: () => void;
  onMetricClick: () => void;
}

function SettingsRow({
  n,
  title,
  desc,
  pill,
  currentSetting,
  onClick,
}: {
  n: number;
  title: string;
  desc: string;
  pill?: string | null;
  currentSetting: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="setup-settings-row" onClick={onClick}>
      <div className="setup-settings-row-inner">
        <div className="setup-settings-row-main">
          <div className="setup-settings-row-num">{n}</div>
          <div>
            <div className="setup-settings-row-title">
              {title}
              {pill && <span className="pill good">{pill}</span>}
            </div>
            <p className="setup-settings-row-desc">{desc}</p>
          </div>
        </div>
        <div className="setup-settings-row-current">
          <span className="setup-settings-row-current-label">Current setting</span>
          <span className="setup-settings-row-current-value">{currentSetting}</span>
        </div>
      </div>
    </button>
  );
}

export function ExperimentSettingsCard({
  plan,
  statusPill,
  onPreprocessingClick,
  onModelClick,
  onEvaluationClick,
  onMetricClick,
}: ExperimentSettingsCardProps) {
  const headingId = useId();

  return (
    <article className="setup-pipeline-card" aria-labelledby={headingId}>
      <div className="setup-pipeline-head">
        <div>
          <h2 id={headingId} className="setup-pipeline-title">
            Experiment settings
          </h2>
          <p className="setup-pipeline-sub">Only the decisions you can still change are shown as steps.</p>
        </div>
        <span className="setup-statuspill mono">{statusPill}</span>
      </div>

      <div className="setup-settings-rows">
        <SettingsRow
          n={1}
          title="Prepare the data"
          desc="Convert the dataset into a form the models can use."
          pill={plan && isRecommendedSelection(plan) ? "Recommended" : null}
          currentSetting={plan ? preprocessingCurrentSetting(plan.preprocessingSteps) : "…"}
          onClick={onPreprocessingClick}
        />
        <SettingsRow
          n={2}
          title="Choose models to compare"
          desc="Select the models GLAMLI will train and compare."
          pill={plan ? activePresetLabel(plan) : null}
          currentSetting={plan ? modelsCountSummary(plan.candidateModelIds) : "…"}
          onClick={onModelClick}
        />
        <SettingsRow
          n={3}
          title="Choose how results are tested"
          desc="Estimate how well each model may perform on unseen data."
          pill={plan && isRecommendedEvaluationSelection(plan) ? "Recommended" : null}
          currentSetting={plan ? evaluationSummary(plan).replace(/\.$/, "") : "…"}
          onClick={onEvaluationClick}
        />
        <SettingsRow
          n={4}
          title="Choose the winning score"
          desc="Pick the score that decides the best model."
          pill={plan && isRecommendedMetricSelection(plan) ? "Recommended" : null}
          currentSetting={plan ? metricCurrentSetting(plan) : "…"}
          onClick={onMetricClick}
        />
      </div>
    </article>
  );
}
