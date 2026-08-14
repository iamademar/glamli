/**
 * Stage 3 (Setup) — candidate-model editor modal. Opened by clicking the "Model
 * comparison" step in the experiment diagram. Presents the Experiment Planner's three
 * named model presets (recommended starter / explainability-first / accuracy-oriented)
 * as selectable cards, plus a "Custom model selection" mode that expands the full
 * approved registry (via getModelOptions — a closed, startup-validated set, so every
 * option always runs) into a filterable browser (CustomModelPicker). Saving persists a
 * NEW, unconfirmed plan version, so the user must re-confirm before Run unlocks.
 *
 * The counterpart to PreprocessingModal. One difference: the `baseline` model is always
 * included (the executor prepends it so results stay interpretable) regardless of which
 * preset/custom path produced the selection. Presentational shell over the shared Modal;
 * the actual save + local plan update is owned by the parent (via onSave), mirroring how
 * confirm() is owned by useSetupPlan.
 */
import { useEffect, useState } from "react";

import { Icon } from "@/components/Icon";
import { Modal } from "@/components/Modal";
import { getModelOptions, type ModelOption } from "@/api/experimentPlans";
import type { ExperimentPlan } from "@/api/types";

import { CustomModelPicker } from "./CustomModelPicker";
import { PRESET_LABELS } from "./planLabels";

interface ModelModalProps {
  plan: ExperimentPlan;
  /** Persist the edited model ids (returns once the new plan version has been adopted). */
  onSave: (ids: string[]) => Promise<boolean>;
  onClose: () => void;
}

const CUSTOM_MODE = "custom";

export function ModelModal({ plan, onSave, onClose }: ModelModalProps) {
  const [options, setOptions] = useState<ModelOption[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(plan.candidateModelIds),
  );
  // Which preset card (by name) is active, or CUSTOM_MODE for the expanded browser.
  // Initialised from the plan's currently active preset, falling back to custom when
  // the current selection doesn't exactly match any preset.
  const [mode, setMode] = useState<string>(plan.activePreset ?? CUSTOM_MODE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Bumped to re-run the options fetch on retry.
  const [attempt, setAttempt] = useState(0);

  const taskType = plan.taskType;
  const presetNames = Object.keys(plan.presetModelIds);

  useEffect(() => {
    // No task type → nothing to plan models for (e.g. an incomplete plan); show the
    // empty state rather than firing a bad request.
    if (!taskType) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    setOptions(null);
    setOptionsError(null);
    // The plan id lets the server grey out dataset-conditional models this dataset
    // cannot run (e.g. a two-category-only model on a 3-class target).
    getModelOptions(taskType, plan.id)
      .then((opts) => {
        if (!cancelled) setOptions(opts);
      })
      .catch((err) => {
        if (cancelled) return;
        setOptionsError(
          err instanceof Error ? err.message : "Couldn't load model options.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [taskType, plan.id, attempt]);

  const selectPreset = (name: string) => {
    setMode(name);
    setSelected(new Set(plan.presetModelIds[name] ?? []));
  };

  const toggleCustom = (id: string) => {
    setMode(CUSTOM_MODE);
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
    // Persist in the option order so the saved list is stable/deterministic. Baseline is
    // always kept server-side, but include it here too (it's implicitly selected in
    // every path) so the request reflects exactly what the user sees. Unavailable
    // options are dropped defensively — they can't be ticked, but a stale selection
    // would otherwise be rejected server-side (422) instead of silently ignored.
    const ids = (options ?? [])
      .filter((o) => o.available || o.id === "baseline")
      .map((o) => o.id)
      .filter((id) => selected.has(id) || id === "baseline");
    const ok = await onSave(ids);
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
    <Modal
      titleId="model-modal-title"
      title="Edit model comparison"
      onClose={onClose}
      footer={footer}
    >
      <div className="modal-body">
        <section>
          <p>
            Choose how GLAMLI should compare models. Start small unless you have a reason to
            test more. The baseline is always included so you can tell whether the other
            models actually learned anything.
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

          {/* Legacy plans saved before presets existed have no presetModelIds — skip
              straight to the custom browser rather than showing a pointless single
              "Custom model selection" radio with nothing to compare it against. */}
          {options && options.length > 0 && presetNames.length > 0 && (
            <div className="model-preset-list">
              {presetNames.map((name) => {
                const ids = plan.presetModelIds[name] ?? [];
                const isSelected = mode === name;
                return (
                  <label
                    key={name}
                    className={"model-preset-card" + (isSelected ? " selected" : "")}
                  >
                    <input
                      type="radio"
                      name="model-preset"
                      checked={isSelected}
                      disabled={saving}
                      onChange={() => selectPreset(name)}
                    />
                    <div className="model-preset-head">
                      <span className="model-preset-title">
                        {PRESET_LABELS[name] ?? name}
                      </span>
                      <span className="model-preset-count">{ids.length} models</span>
                    </div>
                    <p className="model-preset-desc">{plan.presetDescriptions[name]}</p>
                    <div className="model-chip-row">
                      {ids.map((id) => {
                        const opt = options.find((o) => o.id === id);
                        return <span key={id} className="model-chip">{opt?.label ?? id}</span>;
                      })}
                    </div>
                  </label>
                );
              })}

              <label className={"model-preset-card" + (mode === CUSTOM_MODE ? " selected" : "")}>
                <input
                  type="radio"
                  name="model-preset"
                  checked={mode === CUSTOM_MODE}
                  disabled={saving}
                  onChange={() => setMode(CUSTOM_MODE)}
                />
                <div className="model-preset-head">
                  <span className="model-preset-title">Custom model selection</span>
                  <span className="model-preset-count">{selected.size || 1} selected</span>
                </div>
                <p className="model-preset-desc">
                  Choose exact models from the full library. Recommended only if you already
                  know what you want to test.
                </p>
              </label>
            </div>
          )}

          {(mode === CUSTOM_MODE || presetNames.length === 0) && options && options.length > 0 && (
            <CustomModelPicker
              options={options}
              selected={selected}
              onToggle={toggleCustom}
              saving={saving}
            />
          )}

          {options?.length === 0 && (
            <p className="xp-cfg-check-help">No model options are available.</p>
          )}

          {saveError && (
            <p style={{ color: "var(--danger)", marginTop: 8 }}>{saveError}</p>
          )}
        </section>
      </div>
    </Modal>
  );
}
