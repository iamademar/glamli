/**
 * Single-choice group. Authored locally on 2026-08-13 — the Glamli kit has no
 * radio or checkbox component at all.
 *
 * Styled from kit precedent rather than invention: the selected row borrows
 * ColumnChip's selected pairing (--surface-selected fill, --action border),
 * and the legend uses the DS field-label register (--text-hint-size,
 * semibold, sentence case) rather than the legacy app's uppercase eyebrow.
 *
 * Native <input type="radio"> on purpose, never a role="radio" div: arrow-key
 * navigation, form participation and screen-reader semantics come free, and
 * this sits on a study entry screen where they matter.
 */
import { type CSSProperties, type ReactNode, useId } from "react";

export interface RadioOption<T extends string> {
  value: T;
  label: ReactNode;
}

export interface RadioGroupProps<T extends string> {
  /** Shared input name; also the a11y grouping. */
  name: string;
  legend: ReactNode;
  options: readonly RadioOption<T>[];
  value: T;
  onChange: (value: T) => void;
  style?: CSSProperties;
  /** Merged over the legend's defaults — e.g. to set a page's own type scale. */
  legendStyle?: CSSProperties;
  /** Merged over each option row's defaults. */
  optionStyle?: CSSProperties;
}

export function RadioGroup<T extends string>({
  name,
  legend,
  options,
  value,
  onChange,
  style,
  legendStyle,
  optionStyle,
}: RadioGroupProps<T>) {
  const groupId = useId();
  return (
    <fieldset style={{ border: "none", padding: 0, margin: 0, ...style }}>
      <legend
        style={{
          padding: 0,
          marginBottom: "var(--space-2)",
          fontSize: "var(--text-hint-size)",
          fontWeight: "var(--weight-semibold)",
          ...legendStyle,
        }}
      >
        {legend}
      </legend>
      <div style={{ display: "grid", gap: "var(--space-2)" }}>
        {options.map((opt) => {
          const selected = opt.value === value;
          return (
            <label
              key={opt.value}
              htmlFor={`${groupId}-${opt.value}`}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "var(--space-2)",
                padding: "12px 14px",
                borderRadius: "var(--radius-sm)",
                border: `1px solid ${selected ? "var(--action)" : "var(--line)"}`,
                background: selected ? "var(--surface-selected)" : "var(--paper)",
                color: selected ? "var(--ink)" : "var(--ink-muted)",
                fontSize: "var(--text-support-size)",
                lineHeight: "var(--leading-body)",
                cursor: "pointer",
                transition: "background var(--transition), border-color var(--transition)",
                ...optionStyle,
              }}
            >
              <input
                type="radio"
                id={`${groupId}-${opt.value}`}
                name={name}
                value={opt.value}
                checked={selected}
                onChange={() => onChange(opt.value)}
                style={{ marginTop: "3px", accentColor: "var(--action)" }}
              />
              <span>{opt.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
