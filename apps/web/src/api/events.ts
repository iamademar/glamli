/**
 * Telemetry batch endpoint wrapper. Posts validated event envelopes to
 * `POST /api/events/batch`; the backend dedupes on eventId (idempotent), so
 * retries are safe.
 */
import type { EventEnvelope } from "@glamli/study-events";

import { client } from "./client";

export interface EventBatchResponse {
  accepted: number;
  duplicates: number;
  total: number;
}

export function postEvents(events: EventEnvelope[]): Promise<EventBatchResponse> {
  return client.post<EventBatchResponse>("/events/batch", { events });
}
