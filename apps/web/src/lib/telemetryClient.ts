/**
 * Telemetry batching emitter.
 *
 * `emit(name, payload?, extra?)` builds a validated event envelope (via
 * makeEvent, pulling participant/session/condition context from the session
 * store) and queues it. The queue flushes to `POST /api/events/batch` on a short
 * debounce and on page hide/unload (sendBeacon). The backend dedupes on eventId,
 * so a flush that overlaps a beacon is safe.
 *
 * Events are dropped silently if no session is ready yet (e.g. before the
 * SessionGate resolves) — there is no context to attach them to.
 */
import type { EventEnvelope, EventName } from "@glamli/study-events";

import { postEvents } from "@/api/events";
import { useSessionStore } from "@/store/sessionStore";

import { makeEvent } from "./telemetry";

const FLUSH_DEBOUNCE_MS = 1000;

interface EmitExtra {
  stage?: string | null;
  taskCode?: string | null;
  agentRole?: string | null;
  entityId?: string | null;
}

let queue: EventEnvelope[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush();
  }, FLUSH_DEBOUNCE_MS);
}

async function flush(): Promise<void> {
  if (queue.length === 0) return;
  const batch = queue;
  queue = [];
  try {
    await postEvents(batch);
  } catch {
    // Re-queue on failure so the next flush retries (idempotent server-side).
    queue = batch.concat(queue);
  }
}

/** Best-effort synchronous flush for page unload, via sendBeacon. */
function flushBeacon(): void {
  if (queue.length === 0) return;
  const batch = queue;
  queue = [];
  try {
    const body = JSON.stringify({ events: batch });
    const ok =
      typeof navigator !== "undefined" &&
      "sendBeacon" in navigator &&
      navigator.sendBeacon("/api/events/batch", new Blob([body], { type: "application/json" }));
    if (!ok) queue = batch.concat(queue);
  } catch {
    queue = batch.concat(queue);
  }
}

/** Build + queue a telemetry event from the current session context. */
export function emit(
  name: EventName,
  payload: Record<string, unknown> = {},
  extra: EmitExtra = {},
): void {
  const s = useSessionStore.getState();
  if (!s.ready || !s.studySessionId || !s.participantCode || !s.condition) {
    // No session context yet — nothing to attach the event to.
    return;
  }
  const event = makeEvent(
    name,
    {
      participantCode: s.participantCode,
      studySessionId: s.studySessionId,
      condition: s.condition,
      stage: extra.stage ?? null,
      taskCode: extra.taskCode ?? null,
      agentRole: extra.agentRole ?? null,
      entityId: extra.entityId ?? null,
    },
    payload,
  );
  queue.push(event);
  scheduleFlush();
}

/** Force an immediate async flush (used in tests / explicit checkpoints). */
export function flushNow(): Promise<void> {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  return flush();
}

let unloadWired = false;

/** Register the page-hide/unload beacon flush once. */
export function installTelemetryUnloadFlush(): void {
  if (unloadWired || typeof window === "undefined") return;
  unloadWired = true;
  window.addEventListener("pagehide", flushBeacon);
  window.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushBeacon();
  });
}
