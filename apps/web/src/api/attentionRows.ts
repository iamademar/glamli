/**
 * Attention-rows API. Behind one Run page §05 feature bin, a lazy GET for a sample of
 * real dataset rows matching that bin's predicate — a numeric [lo, hi) range or a nominal
 * value on the feature. Fetched only when a bin modal opens (never on page load).
 */
import { client } from "./client";
import type { AttentionRows } from "./types";

export interface AttentionRowsQuery {
  attribute: string;
  /** Numeric range predicate; give both, or give `value` instead. */
  lo?: number | null;
  hi?: number | null;
  /** Nominal value predicate; give this, or give `lo`+`hi` instead. */
  value?: string | null;
}

export async function getAttentionRows(
  runId: string,
  q: AttentionRowsQuery,
): Promise<AttentionRows> {
  const params = new URLSearchParams({ attribute: q.attribute });
  if (q.value != null) {
    params.set("value", q.value);
  } else if (q.lo != null && q.hi != null) {
    params.set("lo", String(q.lo));
    params.set("hi", String(q.hi));
  }
  return client.get<AttentionRows>(
    `/model-runs/${encodeURIComponent(runId)}/attention-rows?${params.toString()}`,
  );
}
