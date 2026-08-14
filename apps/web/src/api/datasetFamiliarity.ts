/**
 * Dataset familiarity API — the user's self-reported overall familiarity with
 * a dataset. A deliberately simplified re-entry of the withdrawn master §5.8
 * `domain_familiarity` concept: a single static self-report the user answers
 * once (in a required modal on Upload), not an LLM-inferred assessment.
 *
 * Unlike the domain specification, `putDatasetFamiliarity` upserts one row per
 * dataset in place (no versioning) — it's live "current state", not an
 * audited decision history.
 *
 * Hand-written like `domainSpecifications.ts` (the repo does not generate api.d.ts).
 */
import { ApiError, client } from "./client";

export type OverallFamiliarity = "familiar" | "somewhat_familiar" | "unfamiliar";

/** Body of PUT /datasets/{id}/familiarity. */
export interface DatasetFamiliarityPayload {
  studySessionId: string;
  overallFamiliarity: OverallFamiliarity;
  /**
   * Optional free text refining the level above. Omit when blank — and note a
   * PUT that omits it *clears* any stored note, since the row is current state
   * rather than a history.
   */
  familiarityNote?: string;
}

/** The current persisted familiarity snapshot for a dataset. */
export interface DatasetFamiliarity {
  datasetId: string;
  overallFamiliarity: OverallFamiliarity;
  /** Null when the user left the optional note blank. */
  familiarityNote: string | null;
}

export async function putDatasetFamiliarity(
  datasetId: string,
  payload: DatasetFamiliarityPayload,
): Promise<DatasetFamiliarity> {
  return client.put<DatasetFamiliarity>(
    `/datasets/${encodeURIComponent(datasetId)}/familiarity`,
    payload,
  );
}

/** The persisted familiarity for a dataset, or null if never answered. */
export async function getDatasetFamiliarity(
  datasetId: string,
): Promise<DatasetFamiliarity | null> {
  try {
    return await client.get<DatasetFamiliarity>(
      `/datasets/${encodeURIComponent(datasetId)}/familiarity`,
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
