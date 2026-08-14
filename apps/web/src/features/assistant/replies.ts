/**
 * Assistant copy builders ported from app-core.jsx: the Setup summary and the
 * refusal-explanation copy. These seed *curated* answers (e.g. the refusal-banner
 * "Explain in chat" escape hatch) that stream locally without a backend round-trip.
 * Pure functions — the streaming/orchestration lives in useChat. Free-text chat
 * itself now goes to the real assistant (`POST /api/chat`); the old substring
 * pattern-matcher has been removed.
 */
import type { MergedSchema, ParsedFile, TaskType } from "@/api/types";
import { inferTaskType } from "@/mocks/infer";

interface FlatCol {
  name: string;
  type: string;
  role: string;
  key: string;
}

function flatColsOf(schema: MergedSchema): FlatCol[] {
  return [
    ...schema.sharedColumns.map((c) => ({
      name: c.name,
      type: c.type,
      role: "normal",
      key: "shared:" + c.name,
    })),
    ...schema.groups.flatMap((g) =>
      g.columns.map((c) => ({
        name: c.name,
        type: c.type,
        role: c.role || "normal",
        key: g.fileId + ":" + c.name,
      })),
    ),
  ];
}

/** Plain-language Setup summary (Stage 3 intro + "something's off" seed). */
export function buildSetupSummary(
  schema: MergedSchema,
  targetKey: string | null,
  taskType: TaskType | null,
  opts?: { prefix?: string },
): string | null {
  const flatCols = flatColsOf(schema);
  if (flatCols.length === 0) return null;
  const prefix = opts?.prefix ? opts.prefix : "";

  if (taskType === "clustering") {
    const inputs = flatCols.filter((c) => c.role !== "joinKey");
    return (
      prefix +
      "Here's how your model will work. It will look at all **" +
      inputs.length +
      " columns** and group rows that behave alike — " +
      "no single column to predict."
    );
  }
  const targetEntry =
    flatCols.find((c) => c.key === targetKey) || flatCols[flatCols.length - 1];
  const inputs = flatCols.filter((c) => c.key !== targetEntry.key && c.role !== "joinKey");
  const task = inferTaskType(
    { name: targetEntry.name, type: targetEntry.type as never },
    taskType,
  );
  const bulletInputs = inputs.map((c) => "· `" + c.name + "`").join("\n\n");
  return (
    prefix +
    "It will look at **" +
    inputs.length +
    " things** about each row:" +
    "\n\n" +
    bulletInputs +
    "\n\nAnd it will predict: `" +
    targetEntry.name +
    "` (" +
    task.phrase +
    ")."
  );
}

/** Long-form explanation of why two files couldn't be combined. */
export function explainRefusalCopy(
  prevFile: ParsedFile | null,
  file: ParsedFile,
  fileColList: (f: ParsedFile) => string,
): string {
  const left = prevFile ? prevFile.name : "the existing dataset";
  const leftCols = prevFile ? fileColList(prevFile) : "(none yet)";
  const rightCols = fileColList(file);
  const leftN = prevFile ? prevFile.columns.length : 0;
  const rightN = file.columns.length;
  return [
    "Sure — happy to walk through it.",
    "",
    "To combine two CSV files into one table I can train a model on, the files need to relate to each other in one of two ways:",
    "",
    "**1. They share a column with matching values.** For example, if both files had a `customer_id` column and the same customer IDs appeared in both, I could **join** them — line up each customer's churn row with their support tickets, side by side.",
    "",
    "**2. They have the same columns and just hold different rows.** For example, two months of sales data with the same columns — I'd **stack** one on top of the other.",
    "",
    "Here's what I found between your two files:",
    "",
    "· `" + left + "` has " + leftN + " columns: " + leftCols + ".",
    "· `" + file.name + "` has " + rightN + " columns: " + rightCols + ".",
    "",
    "No column names match between the two files, so I have nothing obvious to line them up on. I also checked whether values in any column from one file appeared in any column of the other — they don't.",
    "",
    "They're also not stackable, because they describe completely different things — one row in `" +
      left +
      "` is a different kind of row than one row in `" +
      file.name +
      "`. Stacking them would put unrelated values in the same column.",
    "",
    "**What would let me combine them:** if your data has a column I missed that links the two files — for example a date both files cover, or a shared identifier — tell me in the composer below which column to use and I'll re-check.",
    "",
    "If they're genuinely unrelated and you only meant to analyse one of them, hit **Remove this file** on the panel and we'll continue with `" +
      left +
      "`.",
  ].join("\n\n");
}
