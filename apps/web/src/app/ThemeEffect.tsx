/**
 * Applies theme / density / accent to the document root, ported from app-core.jsx.
 * Accents are applied as CSS custom properties (the prototype has no [data-accent]
 * CSS — it sets the variables directly via the ACCENTS map).
 */
import { useEffect } from "react";

import { type AccentName, useWorkflowStore } from "@/store/workflowStore";

export const ACCENTS: Record<AccentName, Record<string, string>> = {
  sage: { "--accent": "#6f8a6a", "--accent-soft": "#e3ebde", "--accent-ink": "#43583f" },
  clay: { "--accent": "#a86b50", "--accent-soft": "#f1e2d8", "--accent-ink": "#6e4633" },
  slate: { "--accent": "#6a7a8c", "--accent-soft": "#dee3ea", "--accent-ink": "#3f4a58" },
  plum: { "--accent": "#8a6a82", "--accent-soft": "#ebdde7", "--accent-ink": "#583f50" },
};

export function ThemeEffect() {
  const tweaks = useWorkflowStore((s) => s.tweaks);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = tweaks.theme;
    root.dataset.density = tweaks.density;
    const accent = ACCENTS[tweaks.accent] || ACCENTS.sage;
    Object.entries(accent).forEach(([k, v]) => root.style.setProperty(k, v));
  }, [tweaks]);
  return null;
}
