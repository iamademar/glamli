/**
 * GLAMLI research telemetry event schema (TypeScript side).
 *
 * The single source of truth is `events.json` (master plan §11), the same file
 * the Python package reads. Nothing here hard-codes the list — `EVENT_NAMES` is
 * derived from the JSON, and a parity test asserts the Python and TS sets are
 * identical.
 */
import { z } from "zod";

import eventsData from "../events.json" with { type: "json" };

type EventsFile = {
  schemaVersion: number;
  groups: Record<string, string[]>;
};

const data = eventsData as EventsFile;

/** All event names, flat, sorted, de-duplicated (matches the Python tuple). */
export const EVENT_NAMES: readonly string[] = Object.freeze(
  Array.from(new Set(Object.values(data.groups).flat())).sort(),
);

/** Event groups preserved for documentation / grouping in UIs. */
export const EVENT_GROUPS: Readonly<Record<string, readonly string[]>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(data.groups).map(([g, names]) => [g, Object.freeze([...names])]),
    ),
  );

/** Valid event names as a union type (runtime-checked via the Zod schema). */
export type EventName = (typeof EVENT_NAMES)[number];

const eventNameSet = new Set(EVENT_NAMES);

export function isEventName(value: string): value is EventName {
  return eventNameSet.has(value);
}

/**
 * The research telemetry event envelope (master plan §11). camelCase on the
 * wire, matching the Python aliases. `serverTimestamp` is stamped by the
 * backend, so it is optional on the client.
 */
export const eventEnvelopeSchema = z.object({
  eventId: z.string(),
  eventVersion: z.number().int().default(1),
  participantCode: z.string(),
  studySessionId: z.string(),
  conditionRunId: z.string().nullish(),
  taskAttemptId: z.string().nullish(),
  condition: z.string(),
  taskCode: z.string().nullish(),
  stage: z.string().nullish(),
  agentRole: z.string().nullish(),
  name: z.string().refine(isEventName, {
    message: "unknown event name; not in the canonical event list",
  }),
  clientTimestamp: z.string(),
  serverTimestamp: z.string().nullish(),
  clientSequence: z.number().int(),
  entityId: z.string().nullish(),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

export const SCHEMA_VERSION = data.schemaVersion;
