/**
 * Direct-labelled bars (no axis) — ported from the prototype's Bars component.
 * Each row carries a label, a raw count (drives the fill width relative to the
 * max), and a pre-formatted display value. Optional selection + subset overlay.
 */
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

import { fmtInt } from "./explore-stats";

export interface BarRow {
  label: string;
  count: number;
  value: ReactNode;
  /** "more" marks a rollup row (the summed tail of low-frequency categories),
   *  which the bar list renders muted/italic via `.xp-bar-row--more`. */
  variant?: "more";
}

interface BarsProps {
  rows: BarRow[];
  onSelect?: (label: string) => void;
  selectedLabel?: string | null;
  subsetCounts?: number[];
}

export function Bars({ rows, onSelect, selectedLabel, subsetCounts }: BarsProps) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="xp-bars">
      {rows.map((r, i) => {
        const isSelected = selectedLabel != null && selectedLabel === r.label;
        const subset = subsetCounts ? subsetCounts[i] || 0 : null;
        const className =
          "xp-bar-row" +
          (isSelected ? " selected" : "") +
          (onSelect ? " selectable" : "") +
          (subsetCounts ? " has-subset" : "") +
          (r.variant === "more" ? " xp-bar-row--more" : "");

        const interactiveProps = onSelect
          ? {
              role: "button" as const,
              tabIndex: 0,
              "aria-pressed": isSelected ? ("true" as const) : ("false" as const),
              "aria-label": (isSelected ? "Clear selection " : "Highlight ") + r.label,
              onClick: (e: MouseEvent<HTMLDivElement>): void => {
                e.preventDefault();
                onSelect(r.label);
              },
              onKeyDown: (e: KeyboardEvent<HTMLDivElement>): void => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(r.label);
                }
              },
            }
          : {};

        return (
          <div className={className} key={i} {...interactiveProps}>
            <span className="xp-bar-lab">
              {isSelected && (
                <span aria-hidden="true" className="xp-bar-tick">
                  ✓{" "}
                </span>
              )}
              {r.label}
            </span>
            <div className="xp-bar-track">
              <div
                className="xp-bar-fill"
                style={{ width: Math.round((r.count / max) * 100) + "%" }}
              />
              {subset != null && subset > 0 && (
                <div
                  className="xp-bar-subset"
                  style={{ width: Math.round((subset / max) * 100) + "%" }}
                  aria-hidden="true"
                />
              )}
            </div>
            <span className="xp-bar-val">
              {r.value}
              {subset != null && (
                <span className="xp-bar-sub">{" · " + fmtInt(subset) + " highlighted"}</span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
