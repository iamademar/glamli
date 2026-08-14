/**
 * Stage 3 (Setup) — the "Custom model selection" advanced browser inside ModelModal.
 * Lets the user search/filter the full approved model registry and hand-pick exact
 * models, instead of taking one of the three curated presets. Controlled component:
 * all selection state is owned by the parent ModelModal (mirrors this codebase's
 * "presentational shell, parent owns state" convention used throughout Setup).
 */
import { useMemo, useState } from "react";

import { Icon } from "@/components/Icon";
import type { ModelOption } from "@/api/experimentPlans";

import { modelWhyFor } from "./planLabels";

const FAMILY_LABELS: Record<string, string> = {
  tree: "Tree",
  linear: "Linear",
  bayes: "Bayes",
  rules: "Rules",
  ensemble: "Ensemble",
  lazy: "Lazy",
};

interface CustomModelPickerProps {
  options: ModelOption[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  saving: boolean;
}

export function CustomModelPicker({ options, selected, onToggle, saving }: CustomModelPickerProps) {
  const [search, setSearch] = useState("");
  const [activeFamilies, setActiveFamilies] = useState<Set<string>>(new Set());

  const families = useMemo(() => {
    const seen = new Set<string>();
    for (const o of options) seen.add(o.family);
    // Fixed, sensible order over whichever families are actually present.
    return Object.keys(FAMILY_LABELS).filter((f) => seen.has(f));
  }, [options]);

  const toggleFamily = (family: string) => {
    setActiveFamilies((prev) => {
      const next = new Set(prev);
      if (next.has(family)) next.delete(family);
      else next.add(family);
      return next;
    });
  };

  const query = search.trim().toLowerCase();
  const visible = options.filter((o) => {
    if (activeFamilies.size > 0 && !activeFamilies.has(o.family)) return false;
    if (query && !o.label.toLowerCase().includes(query)) return false;
    return true;
  });

  const selectedOptions = options.filter((o) => selected.has(o.id) || o.isBaseline);

  return (
    <div className="model-custom-browser">
      <div>
        <input
          className="model-custom-search"
          type="search"
          placeholder="Search models..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search models"
        />

        <div className="model-family-row">
          {families.map((family) => (
            <button
              key={family}
              type="button"
              className={"model-family-chip" + (activeFamilies.has(family) ? " active" : "")}
              onClick={() => toggleFamily(family)}
              aria-pressed={activeFamilies.has(family)}
            >
              {FAMILY_LABELS[family] ?? family}
            </button>
          ))}
        </div>

        <div className="model-custom-list">
          {visible.map((opt) => {
            const locked = opt.isBaseline;
            const unavailable = !opt.available;
            const why = modelWhyFor(opt.id);
            return (
              <label
                key={opt.id}
                className="xp-cfg-check"
                title={
                  locked
                    ? "Always included so results stay interpretable"
                    : unavailable
                      ? (opt.unavailableReason ?? "Not available for this dataset")
                      : undefined
                }
              >
                <input
                  type="checkbox"
                  checked={locked || (!unavailable && selected.has(opt.id))}
                  disabled={locked || unavailable || saving}
                  onChange={() => onToggle(opt.id)}
                />
                <span>
                  {opt.label}
                  {locked && " (always included)"}
                  {unavailable && " (not available for this dataset)"}
                  <span className="xp-cfg-check-help">{opt.description}</span>
                  {unavailable && opt.unavailableReason ? (
                    <span className="xp-cfg-check-help">{opt.unavailableReason}</span>
                  ) : (
                    why && <span className="xp-cfg-check-help">Why: {why}</span>
                  )}
                </span>
              </label>
            );
          })}
          {visible.length === 0 && (
            <p className="xp-cfg-check-help" style={{ padding: "10px 0" }}>
              No models match this search/filter.
            </p>
          )}
        </div>
      </div>

      <aside className="model-custom-sidebar">
        <h4>Current custom set ({selectedOptions.length})</h4>
        <div className="model-custom-sidebar-list">
          {selectedOptions.map((opt) => (
            <div
              key={opt.id}
              className={"model-custom-sidebar-item" + (opt.isBaseline ? " locked" : "")}
            >
              {opt.label}
              {opt.isBaseline ? (
                <span>locked</span>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  onClick={() => onToggle(opt.id)}
                  disabled={saving}
                  aria-label={`Remove ${opt.label}`}
                >
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
