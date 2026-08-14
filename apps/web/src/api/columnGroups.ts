/**
 * Column groups API (slice 10 follow-up, master §8 Stage 5). A plain POST returns the
 * dataset's input columns clustered into a few named sections, used to organize the
 * Predict form instead of one flat list of fields. One call per dataset (the frontend
 * seeds it once and caches it). Hand-written like `columnDescriptions.ts`.
 */
import { client } from "./client";

/** One named section of input columns, in display order. */
export interface ColumnGroup {
  /** Short human-readable section heading (e.g. "Person", "Contact"). */
  name: string;
  /** Real column names under this heading; every input column is in exactly one group. */
  columns: string[];
}

export interface ColumnGroups {
  groups: ColumnGroup[];
}

/** Ask GLAMLI to cluster a dataset's input columns into named form sections. */
export async function requestColumnGroups(input: {
  datasetId: string;
  studySessionId: string;
  targetColumn?: string | null;
  excludedColumns?: string[];
}): Promise<ColumnGroups> {
  return client.post<ColumnGroups>("/column-groups", input);
}
