/**
 * Stage 3 (Setup) — metric editor modal. Opened by clicking the "Choose what 'best'
 * means" step in the experiment diagram. Lets the user override the Experiment Planner's
 * primary metric (the one that decides the winning model) and pick optional secondary
 * metrics (reported for context only). Saving persists a NEW, unconfirmed plan version,
 * so the user must re-confirm before Run unlocks.
 *
 * The counterpart to EvaluationModal (radio group) + ModelModal (live-catalog fetch with
 * skeleton/error/retry): the approved metric set differs by task type, so options are
 * fetched from the server (getMetricOptions), which also flags which metric the planner
 * originally recommended as primary. Secondary metrics exclude whichever metric is the
 * current primary — the primary is never also a "for context" metric.
 */
import { useEffect, useState } from "react";

import { Icon } from "@/components/Icon";
import { Modal } from "@/components/Modal";
import { getMetricOptions, type MetricOption, type MetricUpdate } from "@/api/experimentPlans";
import type { ExperimentPlan } from "@/api/types";

interface MetricModalProps {
  plan: ExperimentPlan;
  /** Persist the edited primary + secondary metrics (returns once the new plan version
   *  has been adopted). */
  onSave: (update: MetricUpdate) => Promise<boolean>;
  onClose: () => void;
}

export function MetricModal({ plan, onSave, onClose }: MetricModalProps) {
  const [options, setOptions] = useState<MetricOption[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [primary, setPrimary] = useState<string>(plan.primaryMetric ?? "");
  const [secondary, setSecondary] = useState<Set<string>>(
    () => new Set(plan.secondaryMetrics),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Bumped to re-run the options fetch on retry.
  const [attempt, setAttempt] = useState(0);

  const taskType = plan.taskType;

  useEffect(() => {
    // No task type → nothing to score (e.g. an incomplete plan); show the empty state
    // rather than firing a bad request.
    if (!taskType) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    setOptions(null);
    setOptionsError(null);
    getMetricOptions(taskType, plan.id)
      .then((opts) => {
        if (!cancelled) setOptions(opts);
      })
      .catch((err) => {
        if (cancelled) return;
        setOptionsError(
          err instanceof Error ? err.message : "Couldn't load the scores.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [taskType, plan.id, attempt]);

  // Selecting a metric as primary removes it from the secondary set — the primary is
  // never also reported "for context".
  const selectPrimary = (id: string) => {
    setPrimary(id);
    setSecondary((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const toggleSecondary = (id: string) => {
    setSecondary((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const invalid = !primary;

  const handleSave = async () => {
    if (invalid) return;
    setSaving(true);
    setSaveError(null);
    // Persist secondaries in option order so the saved list is stable/deterministic, and
    // never include the primary (defence-in-depth — selectPrimary already prunes it).
    const secondaryMetrics = (options ?? [])
      .map((o) => o.id)
      .filter((id) => id !== primary && secondary.has(id));
    const ok = await onSave({ primaryMetric: primary, secondaryMetrics });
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
        disabled={saving || options === null || invalid}
      >
        {saving ? "Saving…" : "Save changes"}
      </button>
    </div>
  );

  return (
    <Modal titleId="metric-modal-title" title="Edit the winning score" onClose={onClose} footer={footer}>
      <div className="modal-body">
        <section>
          <p>
            Choose the score GLAMLI uses to decide the winning model. You can also report
            extra scores for context — they don&apos;t affect which model is chosen.
          </p>

          {options === null && !optionsError && (
            <>
              <div className="skel" style={{ height: 64, width: "100%", marginBottom: 8 }} />
              <div className="skel" style={{ height: 64, width: "100%", marginBottom: 8 }} />
              <div className="skel" style={{ height: 64, width: "100%" }} />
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

          {options && options.length > 0 && (
            <>
              <div className="setup-metric-group-label">Primary score — decides the winner</div>
              {options.map((opt) => (
                <label key={`primary-${opt.id}`} className="xp-cfg-check">
                  <input
                    type="radio"
                    name="primary-metric"
                    checked={primary === opt.id}
                    disabled={saving}
                    onChange={() => selectPrimary(opt.id)}
                  />
                  <span>
                    {opt.label}
                    {opt.isPrimaryRecommended && (
                      <span className="pill good" style={{ marginLeft: 6 }}>
                        Recommended
                      </span>
                    )}
                    <span className="xp-cfg-check-help">{opt.description}</span>
                  </span>
                </label>
              ))}

              <div className="setup-metric-group-label" style={{ marginTop: 16 }}>
                Also report (optional)
              </div>
              {/* The current primary is filtered out — a score can't be both the winner
                  and a for-context extra. Keys stay namespaced (`secondary-`) so React
                  never confuses these checkboxes with the primary radios above as the
                  list re-flows on a primary change. */}
              {options.filter((opt) => opt.id !== primary).length === 0 ? (
                <p className="xp-cfg-check-help">
                  No other scores to add — the primary is the only one for this task.
                </p>
              ) : (
                options
                  .filter((opt) => opt.id !== primary)
                  .map((opt) => (
                    <label key={`secondary-${opt.id}`} className="xp-cfg-check">
                      <input
                        type="checkbox"
                        checked={secondary.has(opt.id)}
                        disabled={saving}
                        onChange={() => toggleSecondary(opt.id)}
                      />
                      <span>
                        {opt.label}
                        <span className="xp-cfg-check-help">{opt.description}</span>
                      </span>
                    </label>
                  ))
              )}
            </>
          )}

          {options?.length === 0 && (
            <p className="xp-cfg-check-help">No scores are available.</p>
          )}

          {saveError && <p style={{ color: "var(--danger)", marginTop: 8 }}>{saveError}</p>}
        </section>
      </div>
    </Modal>
  );
}
