/**
 * telemetryClient — builds schema-valid envelopes from session context, batches
 * them, and drops events when no session is ready. The network POST is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eventEnvelopeSchema } from "@glamli/study-events";

import { useSessionStore } from "@/store/sessionStore";

// Capture what would be POSTed.
const posted: unknown[] = [];
vi.mock("@/api/events", () => ({
  postEvents: (events: unknown[]) => {
    posted.push(...events);
    return Promise.resolve({ accepted: events.length, duplicates: 0, total: events.length });
  },
}));

import { emit, flushNow } from "@/lib/telemetryClient";

function seedSession() {
  useSessionStore.getState().setSession({
      projectId: "project_test",
    studySessionId: "session_test",
    participantCode: "P001",
    condition: "GLAMLI",
    datasetId: null,
    status: "active",
  });
}

beforeEach(() => {
  posted.length = 0;
  useSessionStore.getState().clear();
});
afterEach(() => {
  useSessionStore.getState().clear();
});

describe("telemetryClient", () => {
  it("drops events when no session is ready", async () => {
    emit("stage.entered", {}, { stage: "upload" });
    await flushNow();
    expect(posted).toHaveLength(0);
  });

  it("builds a schema-valid envelope from session context and flushes it", async () => {
    seedSession();
    emit("stage.entered", { from: "upload" }, { stage: "domain" });
    await flushNow();
    expect(posted).toHaveLength(1);
    const evt = posted[0];
    // The envelope passes the shared schema (so the backend will accept it).
    expect(() => eventEnvelopeSchema.parse(evt)).not.toThrow();
    expect((evt as { participantCode: string }).participantCode).toBe("P001");
    expect((evt as { studySessionId: string }).studySessionId).toBe("session_test");
    expect((evt as { stage: string }).stage).toBe("domain");
    expect((evt as { name: string }).name).toBe("stage.entered");
  });

  it("batches multiple events into one flush", async () => {
    seedSession();
    emit("stage.left", {}, { stage: "upload" });
    emit("stage.entered", {}, { stage: "domain" });
    emit("target.selected", { target: "f1:churned" }, { stage: "domain" });
    await flushNow();
    expect(posted).toHaveLength(3);
  });
});
