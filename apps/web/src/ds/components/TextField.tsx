/**
 * Ported from design/Glamli-Design-System/components/core/TextField.jsx on
 * 2026-08-13; types from the kit's TextField.d.ts.
 *
 * Two departures from the kit, both deliberate:
 *   - `labelStyle`/`inputStyle` slots, matching the override surface TextArea
 *     already offers. The kit exposes only a root `style`, which cannot reach
 *     the label or the input — a page setting its own type scale needs both.
 *   - The kit hardcodes `maxWidth: 380px` on the wrapper. Kept as a default so
 *     standalone fields still look right, but overridable via `style` for a
 *     field that shares a flex row.
 */
import {
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  useId,
  useState,
} from "react";

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
  /** Sentence explaining what the field is for, or the error when `invalid`. */
  hint?: ReactNode;
  invalid?: boolean;
  style?: CSSProperties;
  /** Merged over the label's defaults — e.g. to set a page's own type scale. */
  labelStyle?: CSSProperties;
  /** Merged over the input's defaults. */
  inputStyle?: CSSProperties;
}

export function TextField({
  label,
  hint,
  id,
  invalid = false,
  style,
  labelStyle,
  inputStyle,
  ...rest
}: TextFieldProps) {
  const [focus, setFocus] = useState(false);
  const generatedId = useId();
  const fid = id || generatedId;
  const borderColor = invalid
    ? "var(--danger)"
    : focus
      ? "var(--action)"
      : "var(--line-strong)";
  return (
    <div style={{ display: "grid", gap: "6px", maxWidth: "380px", ...style }}>
      {label ? (
        <label
          htmlFor={fid}
          style={{
            fontSize: "var(--text-hint-size)",
            fontWeight: "var(--weight-semibold)",
            ...labelStyle,
          }}
        >
          {label}
        </label>
      ) : null}
      <input
        {...rest}
        id={fid}
        onFocus={(e) => {
          setFocus(true);
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocus(false);
          rest.onBlur?.(e);
        }}
        style={{
          height: "var(--control-height)",
          padding: "0 12px",
          font: "inherit",
          color: "var(--ink)",
          background: "var(--paper)",
          border: `1px solid ${borderColor}`,
          borderRadius: "var(--radius-sm)",
          outline: "none",
          boxShadow: focus ? "var(--focus-ring-inset)" : "none",
          ...inputStyle,
        }}
      />
      {hint ? (
        <span
          style={{
            fontSize: "var(--text-hint-size)",
            color: invalid ? "var(--danger)" : "var(--ink-faint)",
          }}
        >
          {hint}
        </span>
      ) : null}
    </div>
  );
}
