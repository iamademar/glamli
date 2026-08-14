/**
 * Shared plain-language copy for the Domain stage's framing summary.
 *
 * `summarySentence` is the single source of truth for the "what the model will do"
 * sentence, used both by the SummaryRail ("Current setup") and the inline
 * PredictPreview so the two never drift. It flexes by ML-expertise tier and task
 * type; the mono {target} chip is kept in every branch (it drives the inverse-green
 * chip styling). `intermediate` keeps the historical wording so the default doesn't
 * regress.
 */
import type { ReactNode } from "react";

import type { ColumnType, TaskType } from "@/api/types";
import type { MlExpertise } from "@/api/auth";

export function summarySentence(
  mlExpertise: MlExpertise,
  taskType: TaskType | null,
  targetName: string | null,
  targetType: ColumnType | null,
): ReactNode {
  if (taskType === "clustering") {
    if (mlExpertise === "beginner") {
      return <>The model will find groups of similar rows — no answer column needed.</>;
    }
    if (mlExpertise === "advanced") {
      return <>Unsupervised grouping of similar rows; no target column.</>;
    }
    return <>The model will group similar rows together — no target column needed.</>;
  }
  if (taskType && targetName) {
    const target = <strong className="mono">{targetName}</strong>;
    if (taskType === "regression") {
      if (mlExpertise === "beginner") {
        return <>Using the columns to learn from, the model will estimate the number in {target}.</>;
      }
      if (mlExpertise === "advanced") {
        return <>Trains on the remaining features to regress on {target}.</>;
      }
      return <>The model will use the columns to learn from, then predict the value of {target}.</>;
    }
    if (targetType === "boolean") {
      if (mlExpertise === "beginner") {
        return <>Using the columns to learn from, the model will guess whether {target} is yes or no.</>;
      }
      if (mlExpertise === "advanced") {
        return <>Trains on the remaining features to classify {target} (binary).</>;
      }
      return (
        <>The model will use the columns to learn from, then predict whether {target} is yes or no.</>
      );
    }
    if (mlExpertise === "beginner") {
      return <>Using the columns to learn from, the model will guess which group {target} falls into.</>;
    }
    if (mlExpertise === "advanced") {
      return <>Trains on the remaining features to classify {target}.</>;
    }
    return (
      <>The model will use the columns to learn from, then predict which category {target} falls into.</>
    );
  }
  if (mlExpertise === "beginner") {
    return <>Pick what you want to do and the column with the answer, so the model knows what to learn.</>;
  }
  if (mlExpertise === "advanced") {
    return <>Select a task and target so the model has something to fit.</>;
  }
  return <>Pick a question type and target column so the model knows what to practice predicting.</>;
}

/**
 * The PredictPreview's single coherent goal paragraph — the goal, the target's real
 * values (stated once, inline), and the row-count provenance in one tier-aware
 * sentence. Distinct from `summarySentence` (a short, value-free goal line the
 * SummaryRail "Current setup" heading uses): this one folds in the async value data
 * the preview fetches, so it must NOT feed the rail.
 *
 * `values` is the pre-formatted, bold value list (built by the caller from the
 * profile / column values), or null for regression / when no value info is
 * available. `rows` is the dataset row count. Clustering and no-target states are
 * handled by the caller via `summarySentence` (they have nothing to merge).
 */
export function predictParagraph(
  mlExpertise: MlExpertise,
  taskType: "classification" | "regression",
  targetName: string,
  rows: string,
  values: ReactNode | null,
): ReactNode {
  const target = <strong className="mono">{targetName}</strong>;

  if (taskType === "regression") {
    if (mlExpertise === "beginner") {
      return (
        <>
          Using the columns to learn from, the model will estimate the number in {target}, based on
          the {rows} rows in your data.
        </>
      );
    }
    if (mlExpertise === "advanced") {
      return <>Trains on the remaining features to regress on {target}, over {rows} rows.</>;
    }
    return (
      <>
        The model will use the columns to learn from to predict the value of {target}, learned from{" "}
        {rows} rows.
      </>
    );
  }

  // classification — fold the value list inline (in parens) when we have it.
  if (mlExpertise === "beginner") {
    return (
      <>
        The model will guess which value {target} takes
        {values ? <> ({values})</> : null} based on the {rows} rows in your data using the other
        columns.
      </>
    );
  }
  if (mlExpertise === "advanced") {
    return (
      <>
        The model trains on the other features to classify {target}
        {values ? <> ({values})</> : null}, over {rows} rows.
      </>
    );
  }
  return (
    <>
      The model will use the other columns to predict {target}
      {values ? <> ({values})</> : null}, learned from {rows} rows.
    </>
  );
}

/**
 * Intro line for the "all values" modal (opened from the clickable value list). Tier-
 * aware, mirroring `predictParagraph`'s voice: says these are all the target's values,
 * how many there are, and what the bars mean. Classification-only (the modal never
 * opens for regression). `count` is the number of categories; `rows` is preformatted.
 */
export function columnValuesIntro(
  mlExpertise: MlExpertise,
  targetName: string,
  count: number,
  rows: string,
): ReactNode {
  const target = <strong className="mono">{targetName}</strong>;
  if (mlExpertise === "beginner") {
    return (
      <>
        These are the {count} possible answers for {target}. When it makes a prediction, the model
        picks one of them. The bar shows how common each one is across your {rows} rows.
      </>
    );
  }
  if (mlExpertise === "advanced") {
    return (
      <>
        The {count} classes of {target} the model discriminates between. Bars show each class&rsquo;s
        frequency over {rows} rows.
      </>
    );
  }
  return (
    <>
      The model chooses one of these {count} categories when predicting {target}. Each bar shows the
      category&rsquo;s share of the {rows} rows.
    </>
  );
}
