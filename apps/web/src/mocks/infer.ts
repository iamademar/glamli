/**
 * Task-type and target inference helpers, ported verbatim from data.jsx.
 */
import type { Column, MergedSchema, TaskInfo, TaskType } from "@/api/types";

/** Map a target column's dtype + explicit task type to a task description. */
export function inferTaskType(
  col: Column | null | undefined,
  explicitTaskType: TaskType | null | undefined,
): TaskInfo {
  if (explicitTaskType === "clustering") {
    return { kind: "clustering", phrase: "groups of similar rows", metric: "silhouette" };
  }
  if (explicitTaskType === "regression") {
    return { kind: "regression", phrase: "a number", metric: "RMSE" };
  }
  if (explicitTaskType === "classification") {
    if (col && col.type === "categorical")
      return { kind: "multiclass", phrase: "one of N categories", metric: "macro F1" };
    return { kind: "classification", phrase: "yes or no", metric: "accuracy" };
  }
  // Dtype-based fallback.
  if (!col) return { kind: "classification", phrase: "yes or no", metric: "accuracy" };
  if (col.type === "boolean") return { kind: "classification", phrase: "yes or no", metric: "accuracy" };
  if (col.type === "numeric") return { kind: "regression", phrase: "a number", metric: "RMSE" };
  if (col.type === "categorical")
    return { kind: "multiclass", phrase: "one of N categories", metric: "macro F1" };
  return { kind: "classification", phrase: "yes or no", metric: "accuracy" };
}

interface FlatEntry {
  key: string;
  col: MergedSchema["groups"][number]["columns"][number];
}

function flatColumns(schema: MergedSchema): FlatEntry[] {
  return [
    ...schema.sharedColumns.map((c) => ({ key: "shared:" + c.name, col: c })),
    ...schema.groups.flatMap((g) => g.columns.map((c) => ({ key: g.fileId + ":" + c.name, col: c }))),
  ].filter(({ col }) => col.role !== "joinKey");
}

/** Whether a column can be a WEKA class attribute for a classification task. Uses
 *  the authoritative wekaType when present (real datasets), else the collapsed type
 *  (fixtures): nominal covers categorical + boolean, and excludes numeric. */
function isNominalTarget(col: FlatEntry["col"]): boolean {
  if (col.wekaType) return col.wekaType === "nominal";
  return col.type === "categorical" || col.type === "boolean";
}

/** Heuristic target column for Domain entry. */
export function defaultTargetKey(
  schema: MergedSchema | null,
  mode?: "regression" | "classification",
): string | null {
  if (!schema || schema.parsedCount === 0) return null;
  const flat = flatColumns(schema);
  if (flat.length === 0) return null;

  if (mode === "regression") {
    const numerics = flat.filter((e) => e.col.type === "numeric");
    return numerics.length > 0 ? numerics[numerics.length - 1].key : null;
  }

  // Under classification the target must be nominal — never auto-pick a numeric
  // column (it would be filtered out of the dropdown and rejected by the backend).
  const eligible = mode === "classification" ? flat.filter((e) => isNominalTarget(e.col)) : flat;
  if (eligible.length === 0) return null;

  let lastBoolean: FlatEntry | null = null;
  let lastNameMatch: FlatEntry | null = null;
  const nameRe = /(churn|target|label|outcome|status|predict)/i;
  for (const entry of eligible) {
    if (entry.col.type === "boolean") lastBoolean = entry;
    if (nameRe.test(entry.col.name)) lastNameMatch = entry;
  }
  if (lastBoolean) return lastBoolean.key;
  if (lastNameMatch) return lastNameMatch.key;
  return eligible[eligible.length - 1].key;
}

/** Heuristic guess for the Domain task-type radio (or null when no signal). */
export function defaultTaskType(schema: MergedSchema | null): TaskType | null {
  if (!schema || schema.parsedCount === 0) return null;
  const flat = flatColumns(schema);
  if (flat.length === 0) return null;

  const nameRe = /(churn|target|label|outcome|status|predict)/i;
  if (flat.some(({ col }) => col.type === "boolean")) return "classification";
  const named = flat.find(({ col }) => nameRe.test(col.name));
  if (named) {
    return named.col.type === "numeric" ? "regression" : "classification";
  }
  return null;
}
