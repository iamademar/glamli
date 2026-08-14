/**
 * Shared WAI-ARIA tab strip.
 *
 * Extracted from ExploreView, which owned the only implementation until the Domain column
 * modal needed the same thing. Generic over the tab id so each caller keeps its own union
 * type rather than widening to `string`.
 *
 * Implements the tabs pattern: a roving `tabIndex` (only the selected tab is in the page's
 * tab order) plus Arrow-Left/Right to move selection, so the whole strip is one stop for
 * keyboard users. Callers render the panel themselves and are responsible for pairing
 * `aria-controls`/`aria-labelledby` when they need it.
 *
 * Styling lives in `.xp-tabs` / `.xp-tab` (design-system/styles.css).
 */
import { useRef, type KeyboardEvent } from "react";

export interface TabDef<Id extends string> {
  id: Id;
  label: string;
  /** Optional DOM id for the button, so a panel can point at it with aria-labelledby. */
  tabId?: string;
  /** Optional id of the panel this tab controls. */
  panelId?: string;
}

interface TabStripProps<Id extends string> {
  tabs: TabDef<Id>[];
  active: Id;
  onChange: (id: Id) => void;
  /** Names the tablist for screen readers, e.g. "Explore views". */
  ariaLabel: string;
}

export function TabStrip<Id extends string>({
  tabs,
  active,
  onChange,
  ariaLabel,
}: TabStripProps<Id>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number): void => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = (idx + 1) % tabs.length;
      onChange(tabs[next].id);
      refs.current[next]?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = (idx - 1 + tabs.length) % tabs.length;
      onChange(tabs[prev].id);
      refs.current[prev]?.focus();
    }
  };
  return (
    <div className="xp-tabs" role="tablist" aria-label={ariaLabel}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          id={t.tabId}
          role="tab"
          aria-selected={active === t.id ? "true" : "false"}
          aria-controls={t.panelId}
          tabIndex={active === t.id ? 0 : -1}
          className={"xp-tab" + (active === t.id ? " active" : "")}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
