/**
 * "Current setup" rail for the Domain stage: a live summary of the framing
 * (a plain-language sentence describing what the model will predict, plus question
 * type, target, and input-column count) and the Task Framing agent's clarification
 * question. Purely presentational — everything is derived from props on each render,
 * so it always reflects the store in the same commit.
 *
 * Wraps its content in the shared ReviewSidebar shell (also used by Setup's
 * "Proposed experiment plan" rail) so the two advance actions — "Continue" stacked
 * above "Ask about this setup" — sit in the same pinned-footer pattern across both stages.
 */
import type { ReactNode } from "react";

import { Icon } from "@/components/Icon";
import type { ColumnType, TaskType } from "@/api/types";
import type { MlExpertise } from "@/api/auth";
import type { ProblemSpecification } from "@/api/domainSpecifications";
import { ReviewSidebar } from "@/features/setup/ReviewSidebar";

import { TASK_OPTIONS_BY_EXPERTISE } from "./DomainTopline";
import { INPUT_SECTION_LABEL, TARGET_SECTION_LABEL } from "./domainLabels";
import { summarySentence } from "./predictCopy";

// Row labels are summary NOUNS ("what this is"), not the topline's instructional
// labels ("Pick one" makes sense next to a control, but reads oddly as a summary
// heading). The target/input labels reuse the shared section-label maps so the rail
// rows match the main-column section dividers per tier.
const QUESTION_TYPE_ROW_LABEL: Record<MlExpertise, string> = {
  beginner: "What you're doing",
  intermediate: "Question type",
  advanced: "Task type",
};

// The task VALUE echoes the exact option the user picked in the topline dropdown, so
// a beginner sees "Guess the value" (what they chose) rather than the
// unexplained canonical "Classification".
function taskValueLabel(mlExpertise: MlExpertise, taskType: TaskType | null): string {
  if (!taskType) return "—";
  const opt = TASK_OPTIONS_BY_EXPERTISE[mlExpertise].find((o) => o.value === taskType);
  return opt?.label ?? taskType;
}

export function SummaryRail({
  proposal,
  taskType,
  targetName,
  targetType,
  inputCount,
  mlExpertise,
  onSomethingOff,
  onContinue,
  continueDisabled,
  continueLabel,
}: {
  proposal: ProblemSpecification | null;
  taskType: TaskType | null;
  targetName: string | null;
  targetType: ColumnType | null;
  /** Columns the model actually learns from (target and excluded columns already removed). */
  inputCount: number;
  mlExpertise: MlExpertise;
  onSomethingOff: () => void;
  onContinue: () => void;
  continueDisabled: boolean;
  continueLabel: ReactNode;
}) {
  return (
    <aside className="dom-rail">
      <ReviewSidebar
        className="dom-rail-card"
        confirming={false}
        confirmError={null}
        continueDisabled={continueDisabled}
        continueLabel={continueLabel}
        onSomethingOff={onSomethingOff}
        onContinue={onContinue}
      >
        <div className="dom-summary-eyebrow">Current setup</div>
        <h2 className="dom-summary-title">
          {summarySentence(mlExpertise, taskType, targetName, targetType)}
        </h2>
        <div className="dom-summary-row">
          <span>{QUESTION_TYPE_ROW_LABEL[mlExpertise]}</span>
          <span className="val">{taskValueLabel(mlExpertise, taskType)}</span>
        </div>
        {taskType !== "clustering" && (
          <div className="dom-summary-row">
            <span>{TARGET_SECTION_LABEL[mlExpertise]}</span>
            {/* Chip only for a real target; the "—" placeholder stays plain text. */}
            <span className={targetName ? "val mono" : "val"}>{targetName ?? "—"}</span>
          </div>
        )}
        <div className="dom-summary-row">
          <span>{INPUT_SECTION_LABEL[mlExpertise]}</span>
          <span className="val">{inputCount} selected</span>
        </div>
        {proposal?.clarificationRequired && proposal.clarificationQuestion && (
          <div
            className="small"
            style={{ marginTop: 12, fontWeight: 500, color: "var(--accent-ink)" }}
          >
            <Icon name="chat" size={13} /> {proposal.clarificationQuestion}
          </div>
        )}
      </ReviewSidebar>
    </aside>
  );
}
