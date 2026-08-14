/**
 * Telemetry event shape — makeEvent produces an envelope that validates against
 * the shared @glamli/study-events schema; unknown event names are rejected; the
 * required camelCase envelope fields are present.
 */
import { describe, expect, it } from "vitest";

import { eventEnvelopeSchema, isEventName } from "@glamli/study-events";

import { makeEvent } from "@/lib/telemetry";

const ctx = {
  participantCode: "P001",
  studySessionId: "session_1",
  condition: "GLAMLI",
};

describe("makeEvent", () => {
  it("builds an envelope that passes the shared schema", () => {
    const evt = makeEvent("stage.entered", ctx, { stage: "upload" });
    expect(() => eventEnvelopeSchema.parse(evt)).not.toThrow();
  });

  it("includes the required camelCase envelope fields", () => {
    const evt = makeEvent("stage.entered", ctx);
    expect(evt.eventId).toBeTruthy();
    expect(evt.participantCode).toBe("P001");
    expect(evt.studySessionId).toBe("session_1");
    expect(evt.condition).toBe("GLAMLI");
    expect(evt.name).toBe("stage.entered");
    expect(typeof evt.clientTimestamp).toBe("string");
    expect(typeof evt.clientSequence).toBe("number");
  });

  it("assigns a monotonic client sequence", () => {
    const a = makeEvent("stage.entered", ctx);
    const b = makeEvent("stage.left", ctx);
    expect(b.clientSequence).toBeGreaterThan(a.clientSequence);
  });

  it("rejects an unknown event name at the schema layer", () => {
    expect(isEventName("stage.entered")).toBe(true);
    expect(isEventName("bogus.event")).toBe(false);
    // makeEvent is typed to EventName, but the schema refine is the runtime guard.
    const bad = { ...makeEvent("stage.entered", ctx), name: "bogus.event" };
    expect(eventEnvelopeSchema.safeParse(bad).success).toBe(false);
  });
});
