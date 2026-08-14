/**
 * Feature explanations API (plan 08 follow-up, master §8 Stage 3). A plain POST returns
 * one drafted ML-treatment explanation per real column, used to fill the Setup stage's
 * per-feature modal (grounded in the dataset's real values). One call per dataset (the
 * frontend fetches it once on Setup entry). Hand-written like `columnDescriptions.ts`.
 */
import { client } from "./client";

export interface FeatureExplanation {
  /** Short ML-treatment tag, e.g. "Numeric feature", "One-hot encoded". */
  treatmentLabel: string;
  /** 2-4 sentence beginner-tone explanation (markdown). */
  explanation: string;
  /** Optional concrete example built from the dataset's real values. */
  example?: string | null;
}

export interface FeatureExplanations {
  /** An explanation keyed by real column name. */
  explanations: Record<string, FeatureExplanation>;
}

/** Ask GLAMLI to draft an ML-treatment explanation for each column of a dataset. */
export async function requestFeatureExplanations(input: {
  datasetId: string;
  studySessionId: string;
  stage?: string;
}): Promise<FeatureExplanations> {
  return client.post<FeatureExplanations>("/feature-explanations", input);
}
