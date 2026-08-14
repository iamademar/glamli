/**
 * Prediction + confidence-probe API (plan 10, master §8 Stage 5).
 *
 * The Predict stage POSTs one case to the real backend, which scores it against the
 * completed run's selected model — or another leaderboard candidate named by
 * `modelId` — (resolved server-side) and returns the verified result with its class
 * distribution. The plain-language explanation arrives separately: it is an LLM call the
 * backend runs after responding, so it is fetched by re-reading the prediction. The
 * confidence probe records the participant's trust-calibration + action answers.
 *
 *  - `submitPrediction` — score one case; returns a `PredictResult` (explanation null).
 *  - `getPrediction` — re-read it; poll until the explanation lands.
 *  - `submitConfidenceProbe` — record the trust/action responses.
 */
import { client } from "./client";
import type { PredictResult } from "./types";

export interface PredictionInput {
  studySessionId: string;
  datasetId: string;
  modelRunId: string;
  /** Plain attribute name → value (the field-key prefix is stripped before sending). */
  inputs: Record<string, string | number>;
  targetColumn?: string | null;
  taskAttemptId?: string | null;
  /** Which leaderboard candidate to predict with; omitted defaults to the run's selected model. */
  modelId?: string | null;
}

export async function submitPrediction(input: PredictionInput): Promise<PredictResult> {
  return client.post<PredictResult>("/predictions", input);
}

/**
 * Re-read one prediction. The POST above returns with `explanation: null` — the narrative
 * is a multi-second LLM call the backend now runs *after* responding, so the participant
 * sees their verified result immediately instead of waiting on it. Poll this until
 * `explanation` is non-null (see `usePredictExplanation`).
 */
export async function getPrediction(predictionId: string): Promise<PredictResult> {
  return client.get<PredictResult>(`/predictions/${predictionId}`);
}

export interface ConfidenceProbeInput {
  studySessionId: string;
  predictionId?: string | null;
  /** The trust-calibration answer (the confidence question). */
  confidenceRating: string;
  /** The chosen action (the action question). */
  actionChoice?: string | null;
}

export async function submitConfidenceProbe(input: ConfidenceProbeInput): Promise<void> {
  await client.post("/confidence-probes", input);
}
