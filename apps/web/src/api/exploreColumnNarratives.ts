/**
 * Explore column narratives API (master §5.3). A plain POST returns a
 * tone-adjusted narrative per column, shown at the top of the Explore column
 * modal. One call per dataset; the frontend caches it.
 *
 * Each narrative is split by provenance so the modal can render what the user's
 * data supports separately from the model's own interpretation.
 */
import { client } from "./client";

/** One column's narrative, split into grounded (data-backed) and theorized (LLM). */
export interface ColumnNarrativeView {
  /** What the user's notes or the column's own values support; null if nothing is grounded. */
  grounded: string | null;
  /** Where `grounded` came from — null exactly when `grounded` is null. */
  groundedSource: "dictionary" | "values" | null;
  /** The model's own interpretation of the column — always present. */
  theorized: string;
}

export interface ExploreColumnNarratives {
  /** Narratives keyed by column name. */
  descriptions: Record<string, ColumnNarrativeView>;
}

/** Ask GLAMLI to generate tone-adjusted column descriptions for a dataset. */
export async function requestExploreColumnNarratives(input: {
  datasetId: string;
  studySessionId: string;
  stage?: string;
}): Promise<ExploreColumnNarratives> {
  return client.post<ExploreColumnNarratives>("/explore-column-narratives", input);
}
