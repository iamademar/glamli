/**
 * Stage 3 (Setup) — preprocessing editor modal. Opened by clicking the "Preprocessing"
 * step in the experiment diagram. Lists the runnable preprocessing steps (sourced live
 * from WEKA via getPreprocessingOptions — intersected with the steps the executor can
 * actually apply, so every checked option runs on save). Saving persists a NEW,
 * unconfirmed plan version, so the user must re-confirm before Run unlocks.
 *
 * Presentational shell over ExploreModal's *framed* layout (title + footer), which renders
 * the same `.modal-*` bars as the shared Modal but additionally provides the dock context
 * the follow-up pill row needs — clicking a pill slides the modal aside to expose the
 * assistant pane instead of closing it, so the user's unsaved ticks survive. The options
 * fetch has loading / error / retry states because the underlying WEKA capability read can
 * be slow (cold class scan) or unavailable. The actual save + local plan update is owned by
 * the parent (via onSave), mirroring how confirm() is owned by useSetupPlan.
 */
import { useEffect, useState } from "react";

import { useMe } from "@/app/RequireAuth";
import { Icon } from "@/components/Icon";
import { ChatPills } from "@/features/explore/ChatPills";
import { ExploreModal } from "@/features/explore/ExploreModal";
import {
  getPreprocessingOptions,
  type PreprocessingOption,
} from "@/api/experimentPlans";
import type { ExperimentPlan } from "@/api/types";

import { preprocessingQuestions, preprocessingWhyFor } from "./planLabels";

interface PreprocessingModalProps {
  plan: ExperimentPlan;
  /** The uploaded file's name, used to anchor the follow-up questions to the user's own
   *  data. Optional: absent on a mock/fixture file, where the questions fall back to
   *  naming "the dataset" generically. */
  datasetName?: string;
  /** Persist the edited steps (returns once the new plan version has been adopted). */
  onSave: (steps: string[]) => Promise<boolean>;
  onClose: () => void;
}

export function PreprocessingModal({
  plan,
  datasetName,
  onSave,
  onClose,
}: PreprocessingModalProps) {
  const [options, setOptions] = useState<PreprocessingOption[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(plan.preprocessingSteps),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The follow-up row is a primer, so it's offered to the two lower tiers only. Defaults
  // to "intermediate" while /auth/me is in flight, matching DomainStage — an unknown tier
  // errs towards showing the help rather than withholding it.
  const mlExpertise = useMe().data?.mlExpertise ?? "intermediate";
  const showQuestions = mlExpertise === "beginner" || mlExpertise === "intermediate";
  // Bumped to re-run the options fetch on retry.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setOptions(null);
    setOptionsError(null);
    getPreprocessingOptions()
      .then((opts) => {
        if (!cancelled) setOptions(opts);
      })
      .catch((err) => {
        if (cancelled) return;
        setOptionsError(
          err instanceof Error ? err.message : "Couldn't load preprocessing options.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    // Persist in the option order so the saved list is stable/deterministic.
    const steps = (options ?? [])
      .map((o) => o.id)
      .filter((id) => selected.has(id));
    const ok = await onSave(steps);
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
        disabled={saving || options === null}
      >
        {saving ? "Saving…" : "Save changes"}
      </button>
    </div>
  );

  return (
    <ExploreModal
      ariaLabel="Edit preprocessing"
      title="Edit preprocessing"
      onClose={onClose}
      footer={footer}
      wide
    >
      <div className="modal-body">
        <section>
          <p>
            Choose how GLAMLI prepares your columns before the models see them.
          </p>

          {options === null && !optionsError && (
            <>
              <div className="skel" style={{ height: 40, width: "100%", marginBottom: 8 }} />
              <div className="skel" style={{ height: 40, width: "100%", marginBottom: 8 }} />
              <div className="skel" style={{ height: 40, width: "100%" }} />
            </>
          )}

          {optionsError && (
            <div className="setup-prep-error">
              <p style={{ color: "var(--danger)" }}>{optionsError}</p>
              <button className="btn btn-ghost btn-sm" onClick={() => setAttempt((n) => n + 1)}>
                <Icon name="refresh" size={13} /> Try again
              </button>
            </div>
          )}

          {options?.map((opt) => {
            // "Recommended" pins to the ORIGINAL proposal, not the current selection —
            // the checkbox `selected` state above still tracks what the user has chosen.
            const recommended = plan.recommendedPreprocessingSteps.includes(opt.id);
            const why = recommended ? preprocessingWhyFor(plan, opt.id) : "";
            return (
              <label
                key={opt.id}
                className="xp-cfg-check"
                title={opt.available ? undefined : "Not available in WEKA right now"}
              >
                <input
                  type="checkbox"
                  checked={selected.has(opt.id)}
                  disabled={!opt.available || saving}
                  onChange={() => toggle(opt.id)}
                />
                <span>
                  {opt.label}
                  {recommended && (
                    <span className="pill good" style={{ marginLeft: 6 }}>
                      Recommended
                    </span>
                  )}
                  {!opt.available && " (unavailable)"}
                  <span className="xp-cfg-check-help">{opt.description}</span>
                  {why && <span className="xp-cfg-check-help">Why: {why}</span>}
                </span>
              </label>
            );
          })}

          {options?.length === 0 && (
            <p className="xp-cfg-check-help">No preprocessing options are available.</p>
          )}

          {saveError && (
            <p style={{ color: "var(--danger)", marginTop: 8 }}>{saveError}</p>
          )}

          {/* Static concept questions about the steps on offer — keyed to the OPTIONS, not
              the ticked selection, so the row doesn't churn while the user decides. Clicking
              one docks this modal (see the file header) rather than closing it, so `onClose`
              here is only the no-dock fallback ChatPills asks for. */}
          {showQuestions && !!options?.length && (
            <ChatPills
              // `||` not `??`: an empty name falls back too, so the sentence never trails
              // off with "in the context of ?".
              questions={preprocessingQuestions(options, datasetName || "the dataset")}
              onClose={onClose}
            />
          )}
        </section>
      </div>
    </ExploreModal>
  );
}
