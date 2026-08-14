/**
 * Column descriptions API (plan 07 follow-up, master §8 Stage 2). A plain POST returns
 * one drafted plain-language note per real column, used to pre-fill the Domain stage's
 * per-column cards so the user edits rather than writes from scratch. One call per
 * dataset (the frontend seeds it once). Hand-written like `exploreQuestions.ts`.
 */
import { ApiError, client } from "./client";

export interface ColumnDescriptions {
  /** A drafted note keyed by real column name. */
  descriptions: Record<string, string>;
  /** The Domain welcome text, present only on the call that first seeds it. */
  welcomeText?: string | null;
  /** True only when this call created the Domain welcome, so the client injects it once. */
  welcomeCreated: boolean;
}

/** Ask GLAMLI to draft a plain-language note for each column of a dataset. */
export async function requestColumnDescriptions(input: {
  datasetId: string;
  studySessionId: string;
  stage?: string;
}): Promise<ColumnDescriptions> {
  return client.post<ColumnDescriptions>("/column-descriptions", input);
}

export interface DomainWelcome {
  /** The Domain welcome text, present only on the call that first seeds it. */
  welcomeText?: string | null;
  /** True only when this call created the welcome, so the client injects it once. */
  welcomeCreated: boolean;
}

/** Seed the Stage 2 welcome WITHOUT running the column-descriptions agent.
 *  Needed when /domain enters on a draft-cache hit (the draft may have been written
 *  by /explore), where the descriptions call — which normally seeds the greeting —
 *  never runs. Idempotent: a later call returns welcomeCreated=false. */
export async function requestDomainWelcome(input: {
  datasetId: string;
  studySessionId: string;
}): Promise<DomainWelcome> {
  return client.post<DomainWelcome>("/domain-welcome", input);
}

/** The cached drafted per-column notes for a dataset, or null if the agent
 *  hasn't run for it yet — lets the caller skip re-invoking the LLM. */
export async function getColumnDescriptions(
  datasetId: string,
): Promise<ColumnDescriptions | null> {
  try {
    return await client.get<ColumnDescriptions>(
      `/datasets/${encodeURIComponent(datasetId)}/column-descriptions`,
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
