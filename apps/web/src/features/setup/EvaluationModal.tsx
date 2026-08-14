/**
 * Stage 3 (Setup) — evaluation editor modal. Opened by clicking the "Evaluation" step
 * in the experiment diagram. Lets the user override the Experiment Planner's evaluation
 * method (cross-validation vs. a held-out split) and its parameters — fold count/seed
 * for cross-validation, train percent/seed/preserve-order for a percentage split.
 * Saving persists a NEW, unconfirmed plan version, so the user must re-confirm before
 * Run unlocks.
 *
 * Unlike PreprocessingModal/ModelModal there is no live-catalog fetch: the method list
 * and metric labels are static, so this modal has no loading/error/retry scaffolding.
 * Primary/secondary metrics stay read-only here (still LLM-chosen) — only the method
 * and its numeric/boolean knobs are editable.
 */
import { Fragment, useState } from "react";

import { Modal } from "@/components/Modal";
import type { EvaluationUpdate } from "@/api/experimentPlans";
import type { ExperimentPlan } from "@/api/types";

import { EVAL_METHOD_LABELS } from "./planLabels";

interface EvaluationModalProps {
  plan: ExperimentPlan;
  /** Persist the edited method + params (returns once the new plan version has been adopted). */
  onSave: (update: EvaluationUpdate) => Promise<boolean>;
  onClose: () => void;
}

const METHODS: Array<"cross_validation" | "percentage_split"> = [
  "cross_validation",
  "percentage_split",
];

export function EvaluationModal({ plan, onSave, onClose }: EvaluationModalProps) {
  const [method, setMethod] = useState<"cross_validation" | "percentage_split">(
    plan.evaluationMethod === "percentage_split" ? "percentage_split" : "cross_validation",
  );
  const [cvFolds, setCvFolds] = useState(String(plan.cvFolds));
  const [splitSeed, setSplitSeed] = useState(String(plan.splitSeed));
  const [splitTrainPercent, setSplitTrainPercent] = useState(String(plan.splitTrainPercent));
  const [splitPreserveOrder, setSplitPreserveOrder] = useState(plan.splitPreserveOrder);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const foldsNum = Number(cvFolds);
  const seedNum = Number(splitSeed);
  const trainPercentNum = Number(splitTrainPercent);

  const foldsInvalid = !Number.isInteger(foldsNum) || foldsNum < 2;
  const seedInvalid = !Number.isInteger(seedNum);
  const trainPercentInvalid =
    !Number.isFinite(trainPercentNum) || trainPercentNum <= 0 || trainPercentNum >= 100;
  const invalid =
    method === "cross_validation"
      ? foldsInvalid || seedInvalid
      : trainPercentInvalid || seedInvalid;

  const handleSave = async () => {
    if (invalid) return;
    setSaving(true);
    setSaveError(null);
    const update: EvaluationUpdate = {
      evaluationMethod: method,
      cvFolds: method === "cross_validation" ? foldsNum : plan.cvFolds,
      splitSeed: seedNum,
      splitTrainPercent: method === "percentage_split" ? trainPercentNum : plan.splitTrainPercent,
      splitPreserveOrder: method === "percentage_split" ? splitPreserveOrder : plan.splitPreserveOrder,
    };
    const ok = await onSave(update);
    setSaving(false);
    if (ok) onClose();
    else setSaveError("Couldn't save your changes. Check your connection and try again.");
  };

  const footer = (
    <div className="modal-footer">
      <span className="setup-prep-footer-note">
        Saving asks you to review and confirm the plan again.
      </span>
      <button className="btn btn-ghost" onClick={onClose} disabled={saving}>
        Cancel
      </button>
      <button
        className="btn btn-primary"
        onClick={() => void handleSave()}
        disabled={saving || invalid}
      >
        {saving ? "Saving…" : "Save changes"}
      </button>
    </div>
  );

  return (
    <Modal
      titleId="evaluation-modal-title"
      title="Edit evaluation"
      onClose={onClose}
      footer={footer}
    >
      <div className="modal-body">
        <section>
          <p>Choose how GLAMLI measures each model's performance before comparing them.</p>

          {/* Each method's parameters render immediately beneath ITS OWN radio (and only
              while selected), so the fields always read as belonging to the option above
              them. Rendering one shared block after the loop put cross-validation's folds
              below the held-out-split radio. */}
          {METHODS.map((id) => {
            const recommended = plan.recommendedEvaluationMethod === id;
            return (
              <Fragment key={id}>
                <label className="xp-cfg-check">
                  <input
                    type="radio"
                    name="evaluation-method"
                    checked={method === id}
                    disabled={saving}
                    onChange={() => setMethod(id)}
                  />
                  <span>
                    {EVAL_METHOD_LABELS[id]}
                    {recommended && (
                      <span className="pill good" style={{ marginLeft: 6 }}>
                        Recommended
                      </span>
                    )}
                    <span className="xp-cfg-check-help">
                      {id === "cross_validation"
                        ? "Splits the data into folds, training and testing on each in turn."
                        : "Trains on one portion of the data and tests on the rest, held out."}
                    </span>
                  </span>
                </label>

                {method === id && (
                  <div className="setup-eval-params">
                    {id === "cross_validation" ? (
                      <>
                        <label className="setup-eval-field">
                          <span className="setup-eval-label">Number of folds</span>
                          <input
                            type="number"
                            className="setup-eval-input"
                            min={2}
                            step={1}
                            value={cvFolds}
                            disabled={saving}
                            onChange={(e) => setCvFolds(e.target.value)}
                          />
                          {foldsInvalid && (
                            <span className="setup-eval-error">
                              Must be a whole number, at least 2.
                            </span>
                          )}
                        </label>
                        <label className="setup-eval-field">
                          <span className="setup-eval-label">Random seed</span>
                          <input
                            type="number"
                            className="setup-eval-input"
                            step={1}
                            value={splitSeed}
                            disabled={saving}
                            onChange={(e) => setSplitSeed(e.target.value)}
                          />
                          {seedInvalid && (
                            <span className="setup-eval-error">Must be a whole number.</span>
                          )}
                        </label>
                      </>
                    ) : (
                      <>
                        <label className="setup-eval-field">
                          <span className="setup-eval-label">Train percentage</span>
                          <input
                            type="number"
                            className="setup-eval-input"
                            min={1}
                            max={99}
                            step={1}
                            value={splitTrainPercent}
                            disabled={saving}
                            onChange={(e) => setSplitTrainPercent(e.target.value)}
                          />
                          {trainPercentInvalid && (
                            <span className="setup-eval-error">Must be between 0 and 100.</span>
                          )}
                        </label>
                        <label className="setup-eval-field">
                          <span className="setup-eval-label">Random seed</span>
                          <input
                            type="number"
                            className="setup-eval-input"
                            step={1}
                            value={splitSeed}
                            disabled={saving}
                            onChange={(e) => setSplitSeed(e.target.value)}
                          />
                          {seedInvalid && (
                            <span className="setup-eval-error">Must be a whole number.</span>
                          )}
                        </label>
                        <label className="xp-cfg-check">
                          <input
                            type="checkbox"
                            checked={splitPreserveOrder}
                            disabled={saving}
                            onChange={(e) => setSplitPreserveOrder(e.target.checked)}
                          />
                          <span>
                            Preserve row order (no shuffle)
                            <span className="xp-cfg-check-help">
                              Off by default — the data is shuffled before splitting. Turn
                              this on to keep the rows in their original order instead.
                            </span>
                          </span>
                        </label>
                      </>
                    )}
                  </div>
                )}
              </Fragment>
            );
          })}

          {saveError && (
            <p style={{ color: "var(--danger)", marginTop: 8 }}>{saveError}</p>
          )}
        </section>
      </div>
    </Modal>
  );
}
