/**
 * Column helpers shared across stages: flatten the merged schema into a flat
 * list (the repeated `flatCols` pattern), humanize column names, and render
 * inline `code` spans.
 */
import { Fragment, type ReactNode, createElement } from "react";

import type { MergedSchema, SchemaColumn } from "@/api/types";

/** A flattened column with its assumption/override key and source file. */
export interface FlatColumn {
  key: string; // 'fileId:colName' | 'shared:colName'
  col: SchemaColumn;
  fileId: string | null; // null for shared columns
  fileName: string | null;
}

/** Flatten a merged schema into the ordered flat column list the stages use. */
export function flattenColumns(schema: MergedSchema): FlatColumn[] {
  const shared: FlatColumn[] = schema.sharedColumns.map((col) => ({
    key: "shared:" + col.name,
    col,
    fileId: null,
    fileName: null,
  }));
  const grouped: FlatColumn[] = schema.groups.flatMap((g) =>
    g.columns.map((col) => ({
      key: g.fileId + ":" + col.name,
      col,
      fileId: g.fileId,
      fileName: g.name,
    })),
  );
  return [...shared, ...grouped];
}

/** snake_case → Title Case, e.g. avg_resolution_hours → "Avg Resolution Hours". */
export function humanizeColumnName(name: string): string {
  if (!name) return "";
  return String(name)
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** Render a string with `code` spans into a React fragment of `.mono` spans. */
export function renderInlineCode(text: string): ReactNode {
  if (!text) return null;
  const parts = String(text).split(/(`[^`]+`)/g);
  return createElement(
    Fragment,
    null,
    ...parts.map((p, i) => {
      if (p.startsWith("`") && p.endsWith("`")) {
        return createElement(
          "span",
          { key: i, className: "mono", style: { color: "var(--accent-ink)" } },
          p.slice(1, -1),
        );
      }
      return p;
    }),
  );
}
