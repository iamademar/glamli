/**
 * assistantStore — the proactive-message machinery added for dataset orientation:
 * the per-dataset "seen" guard (mirrors shownIntros) and injectAssistant, which
 * streams a system-initiated assistant message into the feed.
 */
import { afterEach, describe, expect, it } from "vitest";

import { useAssistantStore } from "@/store/assistantStore";

afterEach(() => useAssistantStore.getState().clear());

describe("assistantStore seenDatasets guard", () => {
  it("marks a dataset seen once and reports it", () => {
    const s = useAssistantStore.getState();
    expect(s.hasSeenDataset("ds1")).toBe(false);
    s.markDatasetSeen("ds1");
    expect(useAssistantStore.getState().hasSeenDataset("ds1")).toBe(true);
  });

  it("does not duplicate a dataset id", () => {
    const s = useAssistantStore.getState();
    s.markDatasetSeen("ds1");
    s.markDatasetSeen("ds1");
    expect(useAssistantStore.getState().seenDatasets).toEqual(["ds1"]);
  });

  it("clear() resets the seen set", () => {
    useAssistantStore.getState().markDatasetSeen("ds1");
    useAssistantStore.getState().clear();
    expect(useAssistantStore.getState().hasSeenDataset("ds1")).toBe(false);
  });
});

describe("assistantStore thinking indicator", () => {
  it("counts overlapping turns and reports pending while any are active", () => {
    const s = useAssistantStore.getState();
    expect(s.pendingCount).toBe(0);
    s.startThinking();
    s.startThinking();
    expect(useAssistantStore.getState().pendingCount).toBe(2);
    s.stopThinking();
    expect(useAssistantStore.getState().pendingCount).toBe(1);
    s.stopThinking();
    expect(useAssistantStore.getState().pendingCount).toBe(0);
  });

  it("clamps at zero so a redundant stop is a no-op", () => {
    const s = useAssistantStore.getState();
    s.stopThinking();
    s.stopThinking();
    expect(useAssistantStore.getState().pendingCount).toBe(0);
  });

  it("clear() resets the pending count", () => {
    useAssistantStore.getState().startThinking();
    useAssistantStore.getState().clear();
    expect(useAssistantStore.getState().pendingCount).toBe(0);
  });
});

describe("assistantStore injectAssistant", () => {
  it("adds a fully-streamed assistant message tagged with the given stage", async () => {
    await useAssistantStore.getState().injectAssistant("Hello there", 1, 100);
    const msgs = useAssistantStore.getState().messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].who).toBe("assistant");
    expect(msgs[0].stage).toBe(1);
    expect(msgs[0].text).toBe("Hello there");
    // Streaming flag is cleared once the message is fully rendered.
    expect(useAssistantStore.getState().streaming).toBe(false);
  });
});
