/**
 * Topline row for the single-page Domain layout: question-type + target-column
 * selects, plus the Recommended/Reset control. This top target select is where the
 * user sets the target; the TargetCard below mirrors the choice (its chip opens the
 * detail modal to edit the target's description). Both read/write the same store
 * field, so they always agree.
 */
import { Icon } from "@/components/Icon";
import type { TaskType } from "@/api/types";
import type { MlExpertise } from "@/api/auth";
import type { ProblemSpecification } from "@/api/domainSpecifications";

type TaskOption = { value: TaskType; label: string; description: string };

export const TASK_OPTIONS: TaskOption[] = [
  {
    value: "classification",
    label: "Predict a category",
    description: "Yes/no or another fixed set of labels.",
  },
  {
    value: "regression",
    label: "Predict a number",
    description: "A numeric value, amount, count, or score.",
  },
  {
    value: "clustering",
    label: "Find groups",
    description: "No target column. Group rows by similarity.",
  },
];

// Task-type options and the two field labels flex by self-reported ML expertise;
// only the framing changes, never the underlying TaskType values. `intermediate`
// reuses the shared TASK_OPTIONS so that default keeps today's exact wording.
// Exported so the "Current setup" rail echoes the exact option the user picked.
export const TASK_OPTIONS_BY_EXPERTISE: Record<MlExpertise, TaskOption[]> = {
  beginner: [
    {
      value: "classification",
      label: "Guess the value",
      description: "Like yes/no, or another fixed set of labels.",
    },
    {
      value: "regression",
      label: "Estimate a number",
      description: "An amount, count, price, or score.",
    },
    {
      value: "clustering",
      label: "Discover new groups",
      description: "No answer column — group similar rows together.",
    },
  ],
  intermediate: TASK_OPTIONS,
  advanced: [
    {
      value: "classification",
      label: "Classification",
      description: "Predict a categorical label.",
    },
    {
      value: "regression",
      label: "Regression",
      description: "Predict a continuous numeric value.",
    },
    {
      value: "clustering",
      label: "Clustering",
      description: "Unsupervised grouping; no target.",
    },
  ],
};

export const QUESTION_TYPE_LABEL: Record<MlExpertise, string> = {
  beginner: "Pick one",
  intermediate: "Question type",
  advanced: "Task type",
};

// The target label flexes by tier and, for beginners, by task type. The select
// only renders when needsTarget (classification/regression), so taskType is one of
// those two whenever this is shown; classification is the safe default otherwise.
// Exported so the "Current setup" rail (SummaryRail) reuses the exact same label.
export function targetLabelFor(mlExpertise: MlExpertise, taskType: TaskType | null): string {
  if (mlExpertise === "beginner") {
    return taskType === "regression"
      ? "Which column has the number you want to estimate?"
      : "Which column has the value you want to guess?";
  }
  return mlExpertise === "advanced" ? "Target variable" : "Target column";
}

export function DomainTopline({
  taskType,
  targetCol,
  proposal,
  needsTarget,
  visibleTargetCols,
  recommended,
  mlExpertise,
  onChangeTaskType,
  onChangeTarget,
  onResetToDefaults,
  children,
}: {
  taskType: TaskType | null;
  targetCol: string | null;
  proposal: ProblemSpecification | null;
  needsTarget: boolean;
  visibleTargetCols: { name: string; key: string }[];
  recommended: boolean;
  mlExpertise: MlExpertise;
  onChangeTaskType: (t: TaskType) => void;
  onChangeTarget: (key: string) => void;
  onResetToDefaults: () => void;
  /** Rendered inside the same card, below a separator — the predict preview, so the
   *  framing controls and the "here's what that means" preview read as one panel. */
  children?: React.ReactNode;
}) {
  const taskOptions = TASK_OPTIONS_BY_EXPERTISE[mlExpertise];
  const questionTypeLabel = QUESTION_TYPE_LABEL[mlExpertise];
  const targetColumnLabel = targetLabelFor(mlExpertise, taskType);
  return (
    <div className="dom-topline">
      <div className="dom-topline-fields">
        <label className="dom-topline-field">
          <span className="label">{questionTypeLabel}</span>
          <span className="xp-cfg-select-wrap">
            <select
              className="xp-cfg-select"
              aria-label={questionTypeLabel}
              value={taskType ?? ""}
              onChange={(e) => onChangeTaskType(e.target.value as TaskType)}
            >
              {!taskType && <option value="" disabled />}
              {taskOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </span>
        </label>

        {needsTarget && (
          <label className="dom-topline-field">
            <span className="label">{targetColumnLabel}</span>
            {visibleTargetCols.length === 0 ? (
              // No column the chosen task can predict against (e.g. classification but
              // every column is numeric). Explain rather than show an empty dropdown;
              // Continue stays disabled because no target can be chosen.
              <span className="small muted" style={{ maxWidth: 260 }}>
                {taskType === "classification"
                  ? "No categorical columns to predict — switch to a regression task, or none of your columns are categorical."
                  : "No numeric columns to predict — switch to a classification task, or none of your columns are numeric."}
              </span>
            ) : (
              <span className="xp-cfg-select-wrap">
                <select
                  className="xp-cfg-select"
                  aria-label={targetColumnLabel}
                  value={targetCol ?? ""}
                  onChange={(e) => onChangeTarget(e.target.value)}
                >
                  {!targetCol && <option value="">Choose a column…</option>}
                  {visibleTargetCols.map((col) => (
                    <option key={col.key} value={col.key}>
                      {col.name}
                    </option>
                  ))}
                </select>
              </span>
            )}
          </label>
        )}

        <div className="dom-topline-status">
          {proposal &&
            (recommended ? (
              <span className="pill good">Recommended</span>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onResetToDefaults}
              >
                <Icon name="refresh" size={13} /> Reset to defaults
              </button>
            ))}
        </div>
      </div>

      {/* The preview renders nothing until a task type is chosen, so the separator is
          tied to the children themselves — an empty card must not show a stray rule. */}
      {children ? <div className="dom-topline-extra">{children}</div> : null}
    </div>
  );
}
