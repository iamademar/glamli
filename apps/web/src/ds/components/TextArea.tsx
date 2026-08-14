/**
 * Multi-line text input. Authored locally on 2026-08-13 — the Glamli kit has
 * no textarea; its TextField hardcodes <input> with no `as`/`multiline` prop.
 *
 * Built as a structural twin of the kit's TextField.jsx: same focus state, the
 * same border ternary (invalid → --danger, focus → --action, else
 * --line-strong), the same --focus-ring-inset, the same label/hint slots. Only
 * the box differs — a fixed --control-height makes no sense for a multi-line
 * field, so it takes minHeight and vertical resize instead.
 *
 * Keeping it a twin means swapping in a real DS Textarea later is mechanical.
 */
import {
  type CSSProperties,
  type ReactNode,
  type TextareaHTMLAttributes,
  useId,
  useState,
} from "react";

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: ReactNode;
  /** Sentence explaining what the field is for, or the error when `invalid`. */
  hint?: ReactNode;
  invalid?: boolean;
  style?: CSSProperties;
  /** Merged over the label's defaults — e.g. to set a page's own type scale. */
  labelStyle?: CSSProperties;
  /** Merged over the textarea's defaults. */
  inputStyle?: CSSProperties;
}

export function TextArea({
  label,
  hint,
  id,
  invalid = false,
  style,
  labelStyle,
  inputStyle,
  ...rest
}: TextAreaProps) {
  const [focus, setFocus] = useState(false);
  const generatedId = useId();
  const fid = id || generatedId;
  const borderColor = invalid
    ? "var(--danger)"
    : focus
      ? "var(--action)"
      : "var(--line-strong)";
  return (
    <div style={{ display: "grid", gap: "6px", ...style }}>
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
      <textarea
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
          minHeight: "64px",
          padding: "8px 12px",
          font: "inherit",
          color: "var(--ink)",
          background: "var(--paper)",
          border: `1px solid ${borderColor}`,
          borderRadius: "var(--radius-sm)",
          outline: "none",
          resize: "vertical",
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
