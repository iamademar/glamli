/**
 * Multi-CSV merge logic, ported verbatim from data.jsx.
 *
 * `classify` is a pure heuristic deciding join/concat/refused between an
 * incoming file and the prior schema. `mergedSchema` folds (files, merges,
 * typeOverrides) into the column model every stage renders. These are the
 * densest pure functions in the mock layer and are unit-tested.
 */
import type {
  Column,
  ColumnType,
  Fixture,
  MergedSchema,
  MergeResult,
  ParsedFile,
  TypeCoercion,
} from "@/api/types";

import { FILE_FIXTURES, INITIAL_ASSUMPTIONS } from "./fixtures";

let fileIdSeq = 0;
function nextFileId(): string {
  fileIdSeq += 1;
  return "f" + fileIdSeq;
}

/** Build a fresh file entry from a fixture name. */
export function makeFile(
  fixtureName: string,
  opts?: { id?: string; status?: ParsedFile["status"] },
): ParsedFile {
  const base: Fixture | undefined = FILE_FIXTURES[fixtureName];
  if (!base) throw new Error("Unknown fixture: " + fixtureName);
  return {
    id: opts?.id || nextFileId(),
    name: base.name,
    size: base.size,
    rows: base.rows,
    cols: base.cols,
    blurb: base.blurb,
    // Real datasets carry an authoritative WEKA type per column (see
    // dataset_service._ui_type); fixtures only declare the collapsed UI `type`, so
    // synthesize `wekaType` from it (numeric → numeric; categorical/boolean →
    // nominal) unless the fixture already specifies one. Keeps mock columns
    // behaving like real ones for target-eligibility filtering on /domain.
    columns: base.columns.map((c) => ({
      ...c,
      wekaType: c.wekaType ?? (c.type === "numeric" ? "numeric" : "nominal"),
    })),
    preview: base.preview.map((r) => r.slice()),
    status: opts?.status || "parsed",
  };
}

/** Re-key INITIAL_ASSUMPTIONS under a specific fileId (first file lands). */
export function migrateInitialAssumptions(file: ParsedFile): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const col of file.columns) {
    const seed = INITIAL_ASSUMPTIONS[col.name];
    if (seed && seed.length) out[file.id + ":" + col.name] = seed.slice();
  }
  return out;
}

/** Assumption stubs for a newly-arrived file (seeded or empty). */
export function blankAssumptionsForFile(
  file: ParsedFile,
  existing?: Record<string, string[]>,
): Record<string, string[]> {
  const next = { ...(existing || {}) };
  for (const col of file.columns) {
    const k = file.id + ":" + col.name;
    if (k in next) continue;
    const seed = INITIAL_ASSUMPTIONS[col.name];
    next[k] = seed && seed.length ? seed.slice() : [];
  }
  return next;
}

/**
 * classify — pure heuristic on column overlap.
 *   prevSchema — null on file 1, else the previous mergedSchema(...)
 *   candidate  — the file being classified
 *   hint       — optional user-typed hint string from the escape hatch
 */
export function classify(
  prevSchema: MergedSchema | null,
  candidate: ParsedFile,
  hint?: string,
): MergeResult | null {
  if (!prevSchema) {
    return null; // file 1 is always accepted, no merge
  }

  const prevColMap = new Map<string, ColumnType>();
  for (const g of prevSchema.groups) {
    for (const c of g.columns) prevColMap.set(c.name, c.type);
  }
  for (const c of prevSchema.sharedColumns || []) prevColMap.set(c.name, c.type);

  const candCols = candidate.columns;
  const sharedNames: string[] = [];
  const typeMismatches: TypeCoercion[] = [];
  for (const c of candCols) {
    if (prevColMap.has(c.name)) {
      sharedNames.push(c.name);
      const prevType = prevColMap.get(c.name)!;
      if (prevType !== c.type) typeMismatches.push({ col: c.name, from: prevType, to: c.type });
    }
  }

  const prevColCount = prevColMap.size;
  const schemaOverlapPct =
    prevColCount === 0 ? 0 : Math.round((sharedNames.length / prevColCount) * 100);

  // Concat — heavy column overlap, same shape.
  if (schemaOverlapPct >= 80 && candCols.length === prevColCount) {
    return {
      kind: "concat",
      coercions: typeMismatches,
      stats: {
        sharedSchema: sharedNames.length + "/" + Math.max(prevColCount, candCols.length),
        resultRows: prevSchema.rows + candidate.rows,
        resultCols: prevColCount,
      },
    };
  }

  // Join — at least one shared column name, used as key.
  if (sharedNames.length >= 1) {
    let key = sharedNames.find((n) => /(^|_)id$/i.test(n)) || sharedNames[0];
    if (hint) {
      const hintLower = hint.toLowerCase();
      const hinted = sharedNames.find((n) => hintLower.includes(n.toLowerCase()));
      if (hinted) key = hinted;
    }
    const overlap = Math.round(
      (Math.min(prevSchema.rows, candidate.rows) / Math.max(prevSchema.rows, candidate.rows)) * 100,
    );
    return {
      kind: "join",
      keys: [[key, key]],
      stats: {
        overlap,
        resultRows: Math.max(prevSchema.rows, candidate.rows),
        resultCols: prevColCount + (candCols.length - 1),
      },
    };
  }

  // Hint escape hatch — relaxed substring match.
  if (hint) {
    const hintLower = hint.toLowerCase();
    const hintedLeft = [...prevColMap.keys()].find((n) => hintLower.includes(n.toLowerCase()));
    const hintedRight = candCols.map((c) => c.name).find((n) => hintLower.includes(n.toLowerCase()));
    if (hintedLeft && hintedRight) {
      const overlap = Math.round(
        (Math.min(prevSchema.rows, candidate.rows) / Math.max(prevSchema.rows, candidate.rows)) *
          100,
      );
      return {
        kind: "join",
        keys: [[hintedLeft, hintedRight]],
        stats: {
          overlap,
          resultRows: Math.max(prevSchema.rows, candidate.rows),
          resultCols: prevColCount + candCols.length - 1,
        },
      };
    }
  }

  return {
    kind: "refused",
    stats: { resultRows: prevSchema.rows, resultCols: prevColCount },
  };
}

/**
 * mergedSchema — fold (files, merges, typeOverrides) into the structure the
 * stages render. Skips refused files. typeOverrides keyed by
 * 'fileId:colName' | 'shared:colName'.
 */
export function mergedSchema(
  files: ParsedFile[],
  merges?: MergeResult[],
  typeOverrides?: Record<string, ColumnType>,
): MergedSchema {
  const ov = typeOverrides || {};
  const applyOv = (col: Column, key: string): Column => {
    const t = ov[key];
    return t && t !== col.type ? { ...col, type: t } : col;
  };
  const parsed = (files || []).filter((f) => f.status !== "refused");
  if (parsed.length === 0) {
    return { rows: 0, cols: 0, parsedCount: 0, sharedColumns: [], groups: [], joinKeys: [] };
  }
  if (parsed.length === 1) {
    const f0 = parsed[0];
    return {
      rows: f0.rows,
      cols: f0.cols,
      parsedCount: 1,
      sharedColumns: [],
      groups: [
        {
          fileId: f0.id,
          name: f0.name,
          columns: f0.columns.map((c) => ({
            ...applyOv(c, f0.id + ":" + c.name),
            role: "normal",
          })),
        },
      ],
      joinKeys: [],
    };
  }

  const parsedMerges = (merges || []).filter((m) => m && m.kind !== "refused");
  const allConcat = parsedMerges.length > 0 && parsedMerges.every((m) => m.kind === "concat");

  if (allConcat) {
    const first = parsed[0];
    const totalRows = parsed.reduce((s, f) => s + f.rows, 0);
    return {
      rows: totalRows,
      cols: first.cols,
      parsedCount: parsed.length,
      sharedColumns: first.columns.map((c) => ({
        ...applyOv(c, "shared:" + c.name),
        sourceIds: parsed.map((f) => f.id),
      })),
      groups: [],
      joinKeys: [],
    };
  }

  // Join (or mixed).
  const groups: MergedSchema["groups"] = [];
  const joinKeys: MergedSchema["joinKeys"] = [];
  let totalCols = 0;
  let maxRows = 0;

  parsed.forEach((file, i) => {
    const merge = parsedMerges[i - 1];
    const keyOnThisFile = merge && merge.keys ? merge.keys[0][1] : null;
    groups.push({
      fileId: file.id,
      name: file.name,
      columns: file.columns.map((c) => ({
        ...applyOv(c, file.id + ":" + c.name),
        role: i > 0 && c.name === keyOnThisFile ? "joinKey" : "normal",
      })),
    });
    if (i === 0) totalCols += file.columns.length;
    else totalCols += file.columns.length - (keyOnThisFile ? 1 : 0);
    if (file.rows > maxRows) maxRows = file.rows;
    if (merge && merge.keys) {
      const prevFile = parsed[i - 1];
      joinKeys.push([prevFile.id, merge.keys[0][0], file.id, merge.keys[0][1]]);
    }
  });

  return {
    rows: maxRows,
    cols: totalCols,
    parsedCount: parsed.length,
    sharedColumns: [],
    groups,
    joinKeys,
  };
}
