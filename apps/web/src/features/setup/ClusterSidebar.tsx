/**
 * Stage 3 (Setup) review sidebar for the clustering branch — a lighter counterpart
 * to PlanSidebar. There is no experiment plan to confirm (clustering has no target),
 * so it states the main decision (group rows by similarity) and previews the
 * Run-stage payoff. The "Looks right — continue" button is never gated. The shell +
 * pinned actions come from ReviewSidebar. Presentational — all state comes from props.
 */
import { ReviewSidebar } from "./ReviewSidebar";

export function ClusterSidebar({
  rowNoun,
  inputCount,
  clusterCount,
  onSomethingOff,
  onContinue,
}: {
  rowNoun: string;
  inputCount: number;
  clusterCount: number;
  onSomethingOff: () => void;
  onContinue: () => void;
}) {
  return (
    <ReviewSidebar
      confirming={false}
      confirmError={null}
      continueDisabled={false}
      onSomethingOff={onSomethingOff}
      onContinue={onContinue}
    >
      <div className="stage-eyebrow">Proposed grouping setup</div>
      <p className="setup-plan-body">
        Review the setup on the left. The main decision is whether grouping {rowNoun} by similarity
        is what you want.
      </p>

      <div className="setup-decision">
        <span className="setup-decision-eyebrow">Main decision</span>
        <strong className="setup-decision-title">Group {rowNoun} by similarity</strong>
        <p className="setup-decision-body">
          GLAMLI will look across all {inputCount} inputs and sort {rowNoun} into {clusterCount}{" "}
          groups, so rows in the same group look alike. No target column is needed.
        </p>
        <p className="setup-decision-body">
          Continue only if grouping — rather than predicting a specific column — is the question you
          want GLAMLI to answer.
        </p>
      </div>

      <div className="setup-attention-block">
        <div className="stage-eyebrow">Good to know</div>
        <p className="setup-attention-note" style={{ marginTop: 8, fontStyle: "italic" }}>
          What makes each group different is something you&apos;ll see at Run, after the model
          finishes — for example, &ldquo;Group 2 is mostly long-tenure customers with low monthly
          charges.&rdquo;
        </p>
      </div>
    </ReviewSidebar>
  );
}
