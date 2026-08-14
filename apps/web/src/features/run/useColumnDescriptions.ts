/**
 * Resolves a run column's plain name to the participant's own Domain-stage note — the
 * one-line "what this column is" they wrote (or GLAMLI drafted and they kept) on the
 * Domain cards. Same source Predict's field ⓘ popover reads: `workflowStore.assumptions`,
 * keyed by the composite `fileId:col` key. §05's `featureAttention` carries only the plain
 * attribute name, so we flatten the merged schema (`useSchema` + `flattenColumns`) to map
 * name → key, then read the note.
 *
 * Best-effort: if the store isn't hydrated (deep-link / fresh session) or the column has
 * no note, `describe` returns "" and the caller renders no description line.
 */
import { useMemo } from "react";

import { flattenColumns } from "@/lib/columns";
import { useSchema } from "@/store/useSchema";
import { useWorkflowStore } from "@/store/workflowStore";

export interface ColumnDescriptions {
  /** The participant's note for a column by its plain name, or "" when none. */
  describe: (columnName: string) => string;
  /** Every dataset column name, so prose can style column mentions (deduped). */
  columnNames: string[];
}

export function useColumnDescriptions(): ColumnDescriptions {
  const schema = useSchema();
  const assumptions = useWorkflowStore((s) => s.assumptions);

  // name → the participant's note, plus the full name list. Built once per schema/
  // assumptions change. When two files share a column name the first note wins — runs are
  // single-dataset, so this is moot.
  const { byName, columnNames } = useMemo(() => {
    const notes = new Map<string, string>();
    const names: string[] = [];
    const seen = new Set<string>();
    for (const { key, col } of flattenColumns(schema)) {
      if (!seen.has(col.name)) {
        seen.add(col.name);
        names.push(col.name);
      }
      if (notes.has(col.name)) continue;
      const note = assumptions[key]?.find((n) => n && n.trim());
      if (note) notes.set(col.name, note.trim());
    }
    return { byName: notes, columnNames: names };
  }, [schema, assumptions]);

  return { describe: (columnName) => byName.get(columnName) ?? "", columnNames };
}
