/**
 * Model Card API. A per-candidate GET, generated once server-side and cached on
 * the CandidateResult row — the same card is returned on every subsequent open
 * (the underlying facts never change once the run has completed).
 */
import { client } from "./client";
import type { ModelCard } from "./types";

export async function getCandidateModelCard(
  runId: string,
  candidateId: string,
): Promise<ModelCard> {
  return client.get<ModelCard>(
    `/model-runs/${encodeURIComponent(runId)}/candidates/${encodeURIComponent(candidateId)}/model-card`,
  );
}
