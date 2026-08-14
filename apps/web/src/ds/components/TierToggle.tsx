/**
 * Ported verbatim from design/Glamli-Design-System/components/core/TierToggle.jsx
 * on 2026-08-14; types from the kit's TierToggle.d.ts. Segment styling and token
 * lookups are unchanged — only the annotations and the generic are new.
 *
 * Vendored rather than imported, for the same reason as Button: the kit lives
 * outside apps/web (so outside the Vite root and tsconfig's `include`) and is
 * untracked, which would make builds non-reproducible. Re-sync by diffing
 * against the source above.
 *
 * Generic over the tier union rather than plain `string`, matching RadioGroup —
 * it lets a caller keep a literal union ("Beginner" | "Intermediate" | "Expert")
 * intact through onChange instead of widening to string at the boundary.
 *
 * The selected segment inverts to --ink/--paper rather than taking --action:
 * the DS allows one action colour per screen, and on a page with a primary CTA
 * the toggle is not it.
 */
import type { CSSProperties } from "react";

export interface TierToggleProps<T extends string> {
  /** Segment labels, in order. The first is the fallback when `value` is unset. */
  tiers: readonly T[];
  value?: T;
  onChange?: (tier: T) => void;
  style?: CSSProperties;
  /** Accessible name for the group. */
  label?: string;
}

export function TierToggle<T extends string>({
  tiers,
  value,
  onChange,
  style,
  label = "Expertise tier",
}: TierToggleProps<T>) {
  const current = value ?? tiers[0];
  return (
    <div
      role="group"
      aria-label={label}
      style={{
        display: "inline-flex",
        border: "1px solid var(--line-strong)",
        borderRadius: "var(--radius-sm)",
        overflow: "hidden",
        ...style,
      }}
    >
      {tiers.map((tier) => {
        const on = tier === current;
        return (
          <button
            key={tier}
            type="button"
            aria-pressed={on}
            onClick={() => onChange?.(tier)}
            style={{
              font: "inherit",
              fontSize: "var(--text-hint-size)",
              fontWeight: "var(--weight-semibold)",
              padding: "8px 14px",
              border: 0,
              background: on ? "var(--ink)" : "var(--paper)",
              color: on ? "var(--paper)" : "var(--ink-muted)",
              cursor: "pointer",
              transition: "background var(--transition), color var(--transition)",
            }}
          >
            {tier}
          </button>
        );
      })}
    </div>
  );
}
