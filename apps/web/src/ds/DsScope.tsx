/**
 * Opt-in boundary for the Glamli design system.
 *
 * Wrap a page in this and everything inside resolves DS tokens; everything
 * outside keeps rendering from the legacy global sheet. The two systems
 * disagree on canvas, accent, type and radius, so this boundary is what makes
 * page-by-page migration possible at all.
 *
 * Why it works: the DS components carry no class names — they style themselves
 * with inline `var(--token)` lookups. Custom properties inherit, so an element
 * inside resolves `--action-bg` from the wrapper and stops there, never
 * reaching <html>. ThemeEffect's [data-theme]/[data-density] blocks and its
 * inline --accent* styles sit on <html> and simply do not match this div, so
 * there is no specificity contest — the wrapper wins by inheritance, not by
 * out-ranking anything.
 *
 * Consequence worth knowing: dark mode does not reach inside. The DS ships one
 * light palette (its manifest lists no themes), so a wrapped page stays light
 * even with the app's dark toggle on. That is intended, not a bug.
 *
 * Do NOT use a global class (.btn, .card, .muted…) inside this wrapper —
 * --border-strong and --danger exist in both systems with different values, so
 * a global class would silently pick up DS colours.
 *
 * Deliberately a plain JSX wrapper rather than a `useEffect` that toggles a
 * class on <body>: no shared-node mutation, no cleanup for StrictMode to
 * double-invoke, no bad state if a child throws, and DS tokens stay off the
 * ancestor of every portal target.
 */
import type { CSSProperties, ReactNode } from "react";

import "./ds.css";

export interface DsScopeProps {
  children: ReactNode;
  /** Appended to the wrapper's own class. */
  className?: string;
  /** Merged over the wrapper's layout defaults. */
  style?: CSSProperties;
}

/**
 * Fills the app's fixed-height shell. #root is `height:100vh; overflow:hidden`
 * and body is `overflow:hidden`, so the wrapper takes the full height and does
 * its own scrolling — without `overflow:auto` a card taller than the viewport
 * is clipped with no way to reach the rest of it.
 */
const shell: CSSProperties = {
  height: "100%",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  overflow: "auto",
  padding: "var(--space-5)",
};

export function DsScope({ children, className, style }: DsScopeProps) {
  return (
    <div
      className={className ? `glamli-ds ${className}` : "glamli-ds"}
      style={{ ...shell, ...style }}
    >
      {children}
    </div>
  );
}
