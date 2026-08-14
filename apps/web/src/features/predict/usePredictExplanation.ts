/**
 * Fills the Results-Explainer narrative in *after* the prediction has already rendered.
 *
 * `POST /api/predictions` used to await the Explainer — a multi-second, non-streaming
 * Azure OpenAI call — before responding, so the participant sat watching "Predicting…"
 * while a result WEKA had computed in microseconds was held hostage to an LLM. The backend
 * now returns the verified prediction immediately with `explanation: null` and writes the
 * narrative onto the same row from a detached task. This hook re-reads the row until it
 * lands, then merges it into the existing result so the explanation panel appears in place.
 *
 * Bounded on purpose: a permanently-failing Explainer must not spin the client forever.
 * When the attempts run out we simply stop — the prediction stays, the panel stays absent,
 * which is exactly the pre-existing best-effort contract (a failed explanation never
 * invalidates a prediction the participant already made).
 */
import { useEffect, useState } from "react";

import { getPrediction } from "@/api/predictions";
import type { PredictResult } from "@/api/types";

/** ~30s of headroom: comfortably longer than a typical explanation, bounded all the same. */
const POLL_INTERVAL_MS = 1500;
const MAX_ATTEMPTS = 20;

/**
 * Returns whether an explanation is still expected — so the caller can show a "writing…"
 * hint while it's in flight and drop it once we've given up (rather than leaving a
 * shimmer spinning forever against an Explainer that is never going to answer).
 */
export function usePredictExplanation(
  predictResult: PredictResult | null,
  setPredictResult: (r: PredictResult) => void,
): boolean {
  const predictionId = predictResult?.id ?? null;
  const needsExplanation = Boolean(predictionId) && !predictResult?.explanation;
  const [awaiting, setAwaiting] = useState(false);

  useEffect(() => {
    if (!predictionId || !needsExplanation) {
      setAwaiting(false);
      return;
    }

    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    setAwaiting(true);

    const poll = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const fresh = await getPrediction(predictionId);
        if (cancelled) return;
        if (fresh.explanation) {
          setPredictResult(fresh);
          setAwaiting(false);
          return; // landed — stop polling
        }
      } catch {
        // A failed re-read is not worth surfacing: the participant already has their
        // prediction, and the explanation is enrichment. Fall through and retry.
      }
      if (cancelled) return;
      if (attempts < MAX_ATTEMPTS) {
        timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
      } else {
        setAwaiting(false); // gave up — the prediction stands on its own
      }
    };

    timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);

    // Cancel on unmount, and whenever a NEW prediction supersedes this one — otherwise a
    // stale poll could overwrite the newer result with the older row.
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [predictionId, needsExplanation, setPredictResult]);

  return awaiting;
}
