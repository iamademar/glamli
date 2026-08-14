/**
 * Fires a best-effort warm-up ping to weka-api/weka-mcp when a stage that is about to need
 * WEKA mounts. In Azure both services scale to zero (Container Apps `minReplicas: 0`), so
 * the first call after an idle spell pays a JVM (and Node) cold start — and, because
 * weka-api's model cache lives on the JVM heap, a re-read of the model file from an Azure
 * Files share on top. This trades precision for lead time (plan 12 §3.2). The ping is
 * proxied through FastAPI (`POST /api/weka/warmup`) since weka-api/weka-mcp are
 * internal-only and unreachable from the browser directly.
 *
 * Call it from EVERY stage that is a step away from a WEKA call, not just the first: it was
 * originally fired only on Upload, which left the Predict stage exposed — by the time a
 * participant has explored, configured, trained and read their results, both services have
 * long since scaled back to zero, and nothing re-woke them.
 *
 * Errors are swallowed: a failed or slow warm-up ping must never block or disrupt the
 * stage that fired it — at worst the participant sees the ordinary cold-start latency on
 * their next real WEKA call, exactly as if this hook didn't run at all.
 */
import { useEffect } from "react";

import { client } from "@/api/client";

export function useWekaWarmup(): void {
  useEffect(() => {
    client.post("/weka/warmup").catch(() => {
      /* best-effort — a cold or unreachable weka-api/weka-mcp is expected */
    });
  }, []);
}
