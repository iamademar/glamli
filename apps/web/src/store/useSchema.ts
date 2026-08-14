/**
 * Derived schema selector — memoized mergedSchema(files, merges, typeOverrides).
 * The schema is never stored; it is recomputed when its inputs change. This
 * replaces the prototype's `useMemo` in makePageApp.
 */
import { useMemo } from "react";

import type { ColumnType, MergedSchema, WekaColumnType } from "@/api/types";
import { mergedSchema } from "@/mocks/schema";

import { useWorkflowStore } from "./workflowStore";

/**
 * Collapse a WEKA-native override target to the UI {@link ColumnType} the merged-schema
 * display layer (Explore et al.) speaks. Mirrors the backend's _ui_type collapse:
 * numeric → numeric; nominal/string/date → categorical. (`boolean` is a 2-value-nominal
 * detail the override flow doesn't distinguish, so nominal maps to categorical here.)
 */
function wekaToUiType(t: WekaColumnType): ColumnType {
  return t === "numeric" ? "numeric" : "categorical";
}

export function useSchema(): MergedSchema {
  const files = useWorkflowStore((s) => s.files);
  const merges = useWorkflowStore((s) => s.merges);
  const typeOverrides = useWorkflowStore((s) => s.typeOverrides);
  const uiOverrides = useMemo(() => {
    const out: Record<string, ColumnType> = {};
    for (const [key, t] of Object.entries(typeOverrides)) out[key] = wekaToUiType(t);
    return out;
  }, [typeOverrides]);
  return useMemo(
    () => mergedSchema(files, merges, uiOverrides),
    [files, merges, uiOverrides],
  );
}
