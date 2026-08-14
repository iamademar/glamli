/**
 * One conditional note under the column modal's controls, colour-coded by what kind of
 * claim it makes (the "honesty grammar"):
 *
 *   info   (sage)  — a true trade-off observation about the user's current choice
 *   warn   (amber) — a degenerate outcome is likely (fewer groups than asked, etc.)
 *   danger (red)   — a hard constraint or a blocked action
 *
 * At most ONE note shows at a time; precedence (danger > warn > info) is resolved by the
 * caller, so a column with several possible notes always surfaces the most consequential.
 */
import { Icon } from "@/components/Icon";
import type { ReactNode } from "react";

// The Icon set has no warning glyph; severity is carried by colour (see .dom-note-*),
// so all three share the info mark rather than inventing an icon here.
export function StateNote({
  severity,
  children,
}: {
  severity: "info" | "warn" | "danger";
  children: ReactNode;
}) {
  return (
    <div className={`dom-note dom-note-${severity}`}>
      <Icon name="info" size={14} />
      <p>{children}</p>
    </div>
  );
}
