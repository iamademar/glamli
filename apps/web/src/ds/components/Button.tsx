/**
 * Ported verbatim from design/Glamli-Design-System/components/core/Button.jsx
 * on 2026-08-13; types from the kit's Button.d.ts. Render logic and token
 * lookups are unchanged — only the annotations are new.
 *
 * Vendored rather than imported: the kit lives outside apps/web (so outside the
 * Vite root and tsconfig's `include`) and is untracked, which would make builds
 * non-reproducible. Re-sync by diffing against the source above.
 *
 * Hover is React state, not CSS `:hover`, because the kit's components emit no
 * class names at all. That is also what lets DsScope contain them.
 *
 * One deliberate divergence from Button.d.ts: the props also accept the anchor
 * attributes `as="a"` needs. See the note on ElementAttributes below.
 */
import {
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  useState,
} from "react";

/**
 * Anchor attributes are part of the surface because `as="a"` has always been:
 * the kit's untyped JSX spreads `...rest` onto whichever tag it renders, so
 * `href` reached the DOM even while `Button.d.ts` declared only the button
 * attributes. Widening the type describes what the component already does.
 *
 * Union rather than intersection would be stricter — it would reject `href` on
 * a `<button>` — but every attribute the two share (`type`, `onClick`) differs
 * between them, and narrowing on `as` would force a cast at each call site for
 * no real gain. The kit's own types are the thing being corrected here, not the
 * render logic.
 */
type ElementAttributes = ButtonHTMLAttributes<HTMLButtonElement> &
  Pick<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "target" | "rel" | "download">;

export interface ButtonProps extends ElementAttributes {
  /** Visual role. `dissent` is the amber "Something's off" peer of primary. */
  variant?: "primary" | "secondary" | "dissent" | "confirm" | "quiet";
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  /** Render as another element, e.g. `'a'` for a link-shaped action. */
  as?: "button" | "a";
  children?: ReactNode;
}

const base: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "var(--space-2)",
  minHeight: "var(--control-height)",
  padding: "8px 16px",
  border: "1px solid transparent",
  borderRadius: "var(--radius-sm)",
  fontFamily: "var(--font-ui)",
  fontSize: "var(--text-support-size)",
  fontWeight: "var(--weight-semibold)",
  lineHeight: 1,
  cursor: "pointer",
  textDecoration: "none",
  whiteSpace: "nowrap",
  transition:
    "background var(--transition), border-color var(--transition), color var(--transition)",
};

const variants: Record<NonNullable<ButtonProps["variant"]>, CSSProperties> = {
  primary: {
    color: "var(--text-on-action)",
    background: "var(--action-bg)",
    borderColor: "var(--action-bg)",
  },
  secondary: { color: "var(--ink)", background: "var(--paper)", borderColor: "var(--line-strong)" },
  dissent: { color: "var(--caution)", background: "var(--paper)", borderColor: "var(--caution)" },
  confirm: { color: "#fff", background: "var(--confirm)", borderColor: "var(--confirm)" },
  quiet: { color: "var(--ink-muted)", background: "transparent", borderColor: "transparent" },
};

const hovers: Record<NonNullable<ButtonProps["variant"]>, CSSProperties> = {
  primary: { background: "var(--action-bg-hover)", borderColor: "var(--action-bg-hover)" },
  secondary: { borderColor: "var(--ink-faint)" },
  dissent: { background: "var(--caution-soft)" },
  confirm: { background: "#1B5F49", borderColor: "#1B5F49" },
  quiet: { color: "var(--ink)", background: "var(--paper-sunken)" },
};

const sizes: Record<NonNullable<ButtonProps["size"]>, CSSProperties> = {
  sm: { minHeight: "32px", padding: "6px 12px", fontSize: "var(--text-hint-size)" },
  md: {},
  lg: { minHeight: "46px", padding: "10px 22px", fontSize: "15px" },
};

export function Button({
  variant = "primary",
  size = "md",
  disabled = false,
  as = "button",
  children,
  style,
  ...rest
}: ButtonProps) {
  const [hover, setHover] = useState(false);
  const Tag = as as "button";
  return (
    <Tag
      {...rest}
      disabled={Tag === "button" ? disabled : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        ...base,
        ...variants[variant],
        ...sizes[size],
        ...(hover && !disabled ? hovers[variant] : null),
        ...(disabled ? { opacity: 0.45, cursor: "not-allowed" } : null),
        ...style,
      }}
    >
      {children}
    </Tag>
  );
}
