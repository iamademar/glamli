/**
 * Stage intro text, ported from chat.jsx STAGE_INTROS + the inline synthesis in
 * app-core.jsx. `introForStage` returns the text to stream when a stage is first
 * entered, or null if no intro should fire yet (e.g. no data loaded).
 *
 * The synthesized intros (Setup/Predict) depend on live schema/target/task type. The
 * Upload, Domain, and Run welcomes are no longer here — the backend seeds each into
 * the thread (study_service.UPLOAD_WELCOME_TEXT, column_descriptions_service.
 * DOMAIN_WELCOME_LEAD, model_run_service.RUN_WELCOME_TEXT) so they persist and
 * re-hydrate on stage entry instead of being re-typed here on every visit.
 */
import type { MergedSchema, TaskType } from "@/api/types";

import { buildSetupSummary } from "./replies";

const STATIC_INTROS: Record<number, string> = {
  // Stages 1 (Upload), 2 (Domain), and 4 (Run) have no front-end intro: each welcome
  // is seeded into the thread by the backend (see the header comment) and re-hydrated
  // by fetchChatHistory, so it persists instead of being re-typed here on every visit.
};

export interface IntroContext {
  schema: MergedSchema;
  targetCol: string | null;
  taskType: TaskType | null;
}

export function introForStage(stage: number, ctx: IntroContext): string | null {
  const { schema, targetCol, taskType } = ctx;

  // Stage 2 (Domain) has no front-end intro: the welcome (lead + a task-type nudge) is
  // seeded into the thread by the backend (column_descriptions_service, the one call
  // that runs once per dataset on Domain entry) and re-hydrated by fetchChatHistory, so
  // it persists instead of being re-streamed here on every visit — same as Stage 1.

  if (stage === 3) {
    if (taskType === "clustering") {
      if (schema.parsedCount === 0) return null;
      return "Stage 3 of 5 — Setup. You're clustering, so there's no target column — every column feeds into the model, and the model adds a new column called `group` to your data. Each row will get a label (1, 2, 3, or 4) based on which other rows it looks most like. Open the diagram on the right to see the flow.";
    }
    const summary = buildSetupSummary(schema, targetCol, taskType, {
      prefix: "Here's how your model will work. ",
    });
    if (!summary) return null;
    return (
      summary +
      "\n\nIf that's right, hit **continue**. If not, hit **Ask about this experiment plan** and tell me what to change."
    );
  }

  if (stage === 5) {
    if (schema.parsedCount === 0) return null;
    const flatCols = [
      ...schema.sharedColumns.map((c) => ({ name: c.name, key: "shared:" + c.name })),
      ...schema.groups.flatMap((g) =>
        g.columns.map((c) => ({ name: c.name, key: g.fileId + ":" + c.name })),
      ),
    ];
    const target = flatCols.find((c) => c.key === targetCol) || flatCols[flatCols.length - 1];
    return (
      "Now let's test the model on a new row. Enter values for the inputs on the right and I'll predict `" +
      target.name +
      "` for you. Try changing one column at a time to see what moves the prediction."
    );
  }

  return STATIC_INTROS[stage] ?? null;
}

/** Chunk size for synthesized intros (the prototype streams these at 10). */
export function introChunkSize(stage: number): number {
  return stage === 3 || stage === 5 ? 10 : 3;
}
