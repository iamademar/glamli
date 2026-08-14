/**
 * Pure derived-state helpers for the Domain topline's Recommended/Reset control.
 * Mirrors the pattern in features/setup/planLabels.ts (a live-vs-frozen-proposal
 * comparison recomputed every render, no stored "overridden" flag) — but Domain's
 * proposal shape (`ProblemSpecification`) differs from Setup's `ExperimentPlan`,
 * so this is a small local helper rather than a shared import.
 */
import type { TaskType, WekaColumnType } from "@/api/types";
import type { MlExpertise } from "@/api/auth";
import type { ProblemSpecification } from "@/api/domainSpecifications";

import { plainName } from "./useDomainSpec";

// Short-noun target/input labels for header + summary contexts (the main-column
// section dividers and the "Current setup" rail rows). Deliberately distinct from
// the topline's `targetLabelFor`, whose beginner form is a question suited to a form
// control, not a heading. Intermediate matches the app-wide fixed register used on
// every later stage (Setup/Run/Explore/Predict), so it must stay verbatim.
export const TARGET_SECTION_LABEL: Record<MlExpertise, string> = {
  beginner: "The column to predict",
  intermediate: "Target column",
  advanced: "Target variable",
};

export const INPUT_SECTION_LABEL: Record<MlExpertise, string> = {
  beginner: "Columns to learn from",
  intermediate: "Input columns",
  advanced: "Input features",
};

// --- Column-modal binning copy -----------------------------------------------
//
// Tier-varied rather than tier-gated: every user gets the explanation, in their own
// register. The nouns follow the same split as `groupWord` in TypeOverrideOptionsPanel
// ("groups" in the plain register, "bins" where the strategy control is visible) — keep
// the two in step.

/** Anything not explicitly intermediate/advanced reads as beginner. */
export function tierOf(mlExpertise: string | undefined): MlExpertise {
  return mlExpertise === "advanced" || mlExpertise === "intermediate"
    ? mlExpertise
    : "beginner";
}

/** What binning IS — shown above the chart, before the controls that tune it. */
export const BINNING_PRIMER: Record<MlExpertise, string> = {
  beginner:
    "Grouping turns this number into a small set of ranges, so the model learns from " +
    '"low / medium / high" instead of every exact value. That can help it spot a pattern ' +
    "when the exact number matters less than roughly where it falls.",
  intermediate:
    "Grouping converts this numeric column into ordered ranges, so the model learns from " +
    "which range a row falls in rather than its exact value.",
  advanced:
    "Discretises this numeric attribute into ordered bins; the model sees the bin index, " +
    "not the raw value.",
};

/** True iff the live task type + target matches the agent's frozen proposal, no column
 *  has been excluded from the model, AND every column's note and WEKA type still match
 *  their system defaults (the drafted description / the column's real detected type).
 *  Drives the topline's Recommended pill: it shows only while the user hasn't diverged
 *  from the recommendation in any of these four editable things. Exclusion counts as a
 *  divergence because the agent proposes none — the recommended state is that the model
 *  learns from every non-target column. The Task Framing agent
 *  only ever proposes classification/regression (clustering has no target to
 *  recommend), so a live selection of "clustering" can never match and correctly
 *  never shows the pill.
 *
 *  Notes are compared as their persisted (joined, trimmed) form — matching how
 *  `buildSnapshot` flattens each column's notes into the single description sent
 *  to the backend — so purely cosmetic array-shape differences don't register as
 *  a divergence. */
export function isRecommendedFraming(
  proposal: ProblemSpecification | null,
  taskType: TaskType | null,
  targetCol: string | null,
  columns: { key: string; name: string; wekaType: WekaColumnType | undefined }[],
  assumptions: Record<string, string[]>,
  draftedDescriptions: Record<string, string>,
  typeOverrides: Record<string, WekaColumnType>,
  excludedCols: string[],
): boolean {
  if (!proposal || taskType !== proposal.taskType) return false;
  if (!targetCol || plainName(targetCol) !== proposal.targetColumn) return false;
  // The agent never proposes exclusions, so the recommended state is "nothing excluded":
  // dropping any column from the model is a divergence from it.
  if (columns.some((c) => excludedCols.includes(c.key))) return false;
  for (const col of columns) {
    const override = typeOverrides[col.key];
    if (override && override !== col.wekaType) return false;
    const currentNote = (assumptions[col.key] || []).filter((a) => a && a.trim()).join(" ");
    const draftedNote = draftedDescriptions[col.name] ?? "";
    if (currentNote !== draftedNote) return false;
  }
  return true;
}
