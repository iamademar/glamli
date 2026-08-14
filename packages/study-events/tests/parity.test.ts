/**
 * TS-side parity + sanity test (mirror of the Python test_parity.py).
 * Asserts the TS-derived EVENT_NAMES matches the source-of-truth events.json
 * and the expected count/group totals.
 */
import { describe, expect, it } from "vitest";

import { EVENT_GROUPS, EVENT_NAMES, eventEnvelopeSchema, isEventName } from "../ts/index.ts";
import eventsData from "../events.json" with { type: "json" };

const groups = (eventsData as { groups: Record<string, string[]> }).groups;
const jsonNames = [...new Set(Object.values(groups).flat())].sort();

describe("study-events parity", () => {
  it("EVENT_NAMES equals sorted unique source list", () => {
    expect([...EVENT_NAMES]).toEqual(jsonNames);
  });

  it("has no duplicate names in the source", () => {
    const flat = Object.values(groups).flat();
    expect(flat.length).toBe(new Set(flat).size);
  });

  it("matches the master-plan totals (82 names, 13 groups)", () => {
    expect(EVENT_NAMES.length).toBe(82);
    expect(Object.keys(EVENT_GROUPS).length).toBe(13);
  });

  it("isEventName guards correctly", () => {
    expect(isEventName("stage.entered")).toBe(true);
    expect(isEventName("not.a.real.event")).toBe(false);
  });

  it("envelope schema rejects unknown event names", () => {
    const base = {
      eventId: "evt_1",
      participantCode: "P001",
      studySessionId: "session_1",
      condition: "GLAMLI",
      clientTimestamp: new Date().toISOString(),
      clientSequence: 1,
    };
    expect(eventEnvelopeSchema.safeParse({ ...base, name: "stage.entered" }).success).toBe(true);
    expect(eventEnvelopeSchema.safeParse({ ...base, name: "bogus.event" }).success).toBe(false);
  });
});
