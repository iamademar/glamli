/**
 * Explore follow-up questions API (master §5.3). A plain POST returns the clickable
 * follow-up questions shown beside each column and data-quality tile on the Explore
 * screen, grouped by scope — questions only (the answer is produced live by the chat
 * agent via `POST /api/chat` when the user sends one). One call per dataset; the
 * frontend caches it. Replaces the old hardcoded, churn-specific pill copy.
 */
import { client } from "./client";

export interface ExploreQuestions {
  /** Questions keyed by column name. */
  columns: Record<string, string[]>;
  /** Questions keyed by tile kind (rows | columns | missing | outliers | duplicates). */
  tiles: Record<string, string[]>;
}

/** Ask GLAMLI to generate the Explore follow-up questions for a dataset. */
export async function requestExploreQuestions(input: {
  datasetId: string;
  studySessionId: string;
  stage?: string;
}): Promise<ExploreQuestions> {
  return client.post<ExploreQuestions>("/explore-questions", input);
}
