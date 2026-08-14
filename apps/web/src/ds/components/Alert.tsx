/**
 * Ported verbatim from design/Glamli-Design-System/components/core/Alert.jsx
 * on 2026-08-13; types from the kit's Alert.d.ts.
 *
 * Colour is meaning here — confirm, caution, danger — never decoration.
 *
 * Two deliberate carry-overs from the kit: the danger tone's #7C2C28 text is
 * hardcoded upstream (there is no --danger-ink token), and the kit sets no
 * ARIA. `role` is left to the caller so a form error can announce itself
 * without every alert claiming to be live.
 */
import type { CSSProperties, ReactNode } from "react";

export interface AlertProps {
  tone?: "confirm" | "caution" | "danger" | "neutral";
  children?: ReactNode;
  /** Optional trailing control. */
  action?: ReactNode;
  style?: CSSProperties;
  /** Not in the kit: lets a caller announce this alert (e.g. role="alert"). */
  role?: string;
}

const tones: Record<NonNullable<AlertProps["tone"]>, CSSProperties> = {
  confirm: {
    background: "var(--confirm-soft)",
    borderColor: "var(--confirm)",
    color: "var(--confirm-ink)",
  },
  caution: {
    background: "var(--caution-soft)",
    borderColor: "var(--caution)",
    color: "var(--caution-ink)",
  },
  danger: { background: "var(--danger-soft)", borderColor: "var(--danger)", color: "#7C2C28" },
  neutral: {
    background: "var(--paper-sunken)",
    borderColor: "var(--line-strong)",
    color: "var(--ink-muted)",
  },
};

export function Alert({ tone = "neutral", children, action, style, role }: AlertProps) {
  return (
    <div
      role={role}
      style={{
        display: "flex",
        gap: "10px",
        alignItems: "flex-start",
        padding: "12px 14px",
        borderRadius: "var(--radius-sm)",
        border: "1px solid",
        fontSize: "var(--text-support-size)",
        maxWidth: "620px",
        ...tones[tone],
        ...style,
      }}
    >
      <span style={{ flex: 1 }}>{children}</span>
      {action}
    </div>
  );
}
