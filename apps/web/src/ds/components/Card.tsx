/**
 * Ported verbatim from design/Glamli-Design-System/components/core/Card.jsx
 * on 2026-08-13; types from the kit's Card.d.ts.
 *
 * Renders <section> with the one shadow token when raised. The kicker's
 * uppercase + .1em treatment is reserved for cards — it is not the wordmark
 * style (see the kit's brand-wordmark card).
 */
import type { CSSProperties, ReactNode } from "react";

export interface CardProps {
  title?: string;
  /** Small uppercase action-blue label above the title. */
  kicker?: string;
  /** Apply the one shadow token. Default true. */
  raised?: boolean;
  /** 16px padding instead of 24px. */
  tight?: boolean;
  children?: ReactNode;
  footer?: ReactNode;
  style?: CSSProperties;
}

export function Card({
  title,
  kicker,
  raised = true,
  tight = false,
  children,
  footer,
  style,
}: CardProps) {
  return (
    <section
      style={{
        background: "var(--surface-card)",
        border: "1px solid var(--border-default)",
        borderRadius: "var(--radius-md)",
        padding: tight ? "var(--gutter-card-tight)" : "var(--gutter-card)",
        boxShadow: raised ? "var(--shadow)" : "none",
        ...style,
      }}
    >
      {kicker ? (
        <p
          style={{
            color: "var(--action)",
            fontSize: "var(--text-kicker)",
            fontWeight: "var(--weight-bold)",
            letterSpacing: "var(--tracking-kicker)",
            textTransform: "uppercase",
            marginBottom: "var(--space-3)",
          }}
        >
          {kicker}
        </p>
      ) : null}
      {title ? (
        <h3
          style={{
            fontSize: "var(--text-section)",
            fontWeight: "var(--weight-semibold)",
            marginBottom: "var(--space-2)",
          }}
        >
          {title}
        </h3>
      ) : null}
      {children}
      {footer ? (
        <div
          style={{
            marginTop: "var(--space-4)",
            paddingTop: "var(--space-4)",
            borderTop: "1px solid var(--line)",
          }}
        >
          {footer}
        </div>
      ) : null}
    </section>
  );
}
