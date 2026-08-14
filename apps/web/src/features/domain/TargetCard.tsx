/**
 * The "column to predict" section: the chosen target shown as a single dark chip
 * with its type and a one-line caption. The target is *picked* in the topline select;
 * clicking the chip here opens the detail modal to edit the target's description.
 * Not rendered for clustering.
 */
import type { TaskType } from "@/api/types";
import type { MlExpertise } from "@/api/auth";

import { TYPE_LABELS } from "./columnTypes";

// A one-line "what this column is" caption, tier- and task-aware. Beginners get the
// plainest framing; advanced users get the terse one.
function targetCaption(mlExpertise: MlExpertise, taskType: TaskType | null): string {
  if (taskType === "regression") {
    if (mlExpertise === "beginner") return "The number the model will estimate for each row";
    if (mlExpertise === "advanced") return "The numeric variable the model regresses on";
    return "The value the model will predict for each row";
  }
  if (mlExpertise === "beginner") return "The group the model will sort each row into";
  if (mlExpertise === "advanced") return "The class label the model predicts";
  return "The category the model will predict for each row";
}

interface TargetCardProps {
  label: string;
  targetName: string | null;
  targetWekaType: string | null;
  taskType: TaskType | null;
  mlExpertise: MlExpertise;
  /** Composite key of the target, so its chip can open the detail modal. */
  targetKey: string | null;
  onOpen: (key: string) => void;
}

export function TargetCard({
  label,
  targetName,
  targetWekaType,
  taskType,
  mlExpertise,
  targetKey,
  onOpen,
}: TargetCardProps) {
  const typeText = targetWekaType ? (TYPE_LABELS[targetWekaType] ?? targetWekaType) : null;
  return (
    <div>
      <div className="dom-col-section-label" style={{ marginBottom: 10 }}>{label}</div>
      <div className="dom-target-card">
        {targetName && targetKey ? (
          <>
            <button
              type="button"
              className="dom-target-chip"
              title="Edit this column's description"
              onClick={() => onOpen(targetKey)}
            >
              {targetName}
            </button>
            {typeText && <span className="dom-target-type">{typeText}</span>}
            <span className="dom-target-caption">{targetCaption(mlExpertise, taskType)}</span>
          </>
        ) : (
          <span className="dom-target-caption">
            No column chosen yet — pick one above to set what the model predicts.
          </span>
        )}
      </div>
    </div>
  );
}
