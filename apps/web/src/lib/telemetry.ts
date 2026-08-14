/**
 * Research-telemetry event builder.
 *
 * Builds an EventEnvelope (the shared @glamli/study-events schema) for a known
 * event name. In this increment events are constructed and shape-validated but
 * not yet POSTed — plan 03 wiring adds the batched emitter to /api/events/batch.
 * Keeping the builder here means the frontend never invents an event name.
 */
import { type EventName, eventEnvelopeSchema } from "@glamli/study-events";

import { nowTime } from "./time";

const SEQ_KEY_PREFIX = "glamli_client_seq:";

/**
 * Monotonic client sequence, persisted per participant in localStorage so it
 * keeps increasing across page reloads. This makes (participantCode,
 * clientSequence) a genuine per-participant ordering key — a fresh page load
 * must NOT restart it at 1, or two distinct events would collide on that pair
 * server-side. Falls back to an in-memory counter if storage is unavailable.
 */
let memSeq = 0;

export function nextClientSequence(participantCode?: string): number {
  if (!participantCode || typeof localStorage === "undefined") {
    memSeq += 1;
    return memSeq;
  }
  const key = SEQ_KEY_PREFIX + participantCode;
  try {
    const next = (parseInt(localStorage.getItem(key) ?? "0", 10) || 0) + 1;
    localStorage.setItem(key, String(next));
    return next;
  } catch {
    memSeq += 1;
    return memSeq;
  }
}

export interface MakeEventContext {
  participantCode: string;
  studySessionId: string;
  condition: string;
  conditionRunId?: string | null;
  taskAttemptId?: string | null;
  taskCode?: string | null;
  stage?: string | null;
  agentRole?: string | null;
  entityId?: string | null;
}

/** Build a validated telemetry event envelope (camelCase wire shape). */
export function makeEvent(
  name: EventName,
  ctx: MakeEventContext,
  payload: Record<string, unknown> = {},
) {
  const envelope = {
    eventId: cryptoRandomId(),
    eventVersion: 1,
    participantCode: ctx.participantCode,
    studySessionId: ctx.studySessionId,
    conditionRunId: ctx.conditionRunId ?? null,
    taskAttemptId: ctx.taskAttemptId ?? null,
    condition: ctx.condition,
    taskCode: ctx.taskCode ?? null,
    stage: ctx.stage ?? null,
    agentRole: ctx.agentRole ?? null,
    name,
    clientTimestamp: new Date().toISOString(),
    clientSequence: nextClientSequence(ctx.participantCode),
    entityId: ctx.entityId ?? null,
    payload,
  };
  // Validate at construction so a malformed event fails fast (and unknown event
  // names are rejected by the schema's refine on `name`).
  return eventEnvelopeSchema.parse(envelope);
}

function cryptoRandomId(): string {
  // Prefer crypto.randomUUID where available; fall back to a timestamped rand.
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return "evt_" + crypto.randomUUID();
  }
  return "evt_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// re-export for callers that just need the time helper alongside telemetry
export { nowTime };
