/**
 * assistantStore.mergeMessages — the per-stage re-hydrate primitive. Unions the
 * persisted transcript into the current feed without replacing it: dedupes by
 * backend id, never drops client-only or in-flight bubbles, and re-seeds the
 * orientation fire-once guard. Covers the duplicate-welcome regressions that
 * motivated it.
 */
import { afterEach, describe, expect, it } from "vitest";

import { useAssistantStore, type ChatMessage } from "@/store/assistantStore";

afterEach(() => useAssistantStore.getState().clear());

const hist = (id: string, text: string, stage: number | null = 1): ChatMessage => ({
  id,
  who: "assistant",
  text,
  t: "12:00",
  stage,
});

describe("assistantStore mergeMessages", () => {
  it("merging into an empty feed yields the history set", () => {
    const msgs = [hist("msg_1", "Welcome"), hist("msg_2", "Orientation")];
    useAssistantStore.getState().mergeMessages(msgs);
    expect(useAssistantStore.getState().messages.map((m) => m.id)).toEqual(["msg_1", "msg_2"]);
  });

  it("preserves client-only (m…) bubbles and appends only unseen history rows", () => {
    // A client-only bubble already in the feed (e.g. a curated escape-hatch reply).
    useAssistantStore.setState({
      messages: [{ id: "m5", who: "assistant", text: "local reply", t: "12:00", stage: 1 }],
    });
    useAssistantStore.getState().mergeMessages([hist("msg_1", "Welcome")]);
    const ids = useAssistantStore.getState().messages.map((m) => m.id);
    expect(ids).toEqual(["m5", "msg_1"]); // client bubble kept, history appended
  });

  it("merging the same history twice is idempotent (no duplicate welcome)", () => {
    const msgs = [hist("msg_1", "Welcome")];
    useAssistantStore.getState().mergeMessages(msgs);
    useAssistantStore.getState().mergeMessages(msgs);
    expect(useAssistantStore.getState().messages).toHaveLength(1);
  });

  it("does not duplicate a welcome already injected this session (text+stage fallback)", () => {
    // An injected welcome carries a client id but the same text+stage as history.
    useAssistantStore.setState({
      messages: [{ id: "m1", who: "assistant", text: "Welcome", t: "12:00", stage: 2 }],
    });
    useAssistantStore.getState().mergeMessages([hist("msg_9", "Welcome", 2)]);
    const welcomes = useAssistantStore
      .getState()
      .messages.filter((m) => m.text === "Welcome" && m.stage === 2);
    expect(welcomes).toHaveLength(1);
  });

  it("does not wipe an in-flight (empty/streaming) assistant bubble", () => {
    useAssistantStore.setState({
      messages: [{ id: "m7", who: "assistant", text: "", t: "12:00", stage: 1 }],
      streaming: true,
    });
    useAssistantStore.getState().mergeMessages([hist("msg_1", "Welcome")]);
    const ids = useAssistantStore.getState().messages.map((m) => m.id);
    expect(ids).toContain("m7"); // streaming bubble survived
    expect(useAssistantStore.getState().streaming).toBe(true);
  });

  it("re-seeds the orientation fire-once guard via markSeenDatasetId", () => {
    useAssistantStore
      .getState()
      .mergeMessages([hist("msg_1", "Welcome")], { markSeenDatasetId: "ds1" });
    expect(useAssistantStore.getState().hasSeenDataset("ds1")).toBe(true);
  });

  it("card messages skip the text+stage fallback dedupe (id is authoritative)", () => {
    const card = {
      version: 1,
      datasetId: "ds_a",
      fileName: "a.csv",
      intro: "Four questions:",
      items: [],
    };
    const otherCard = { ...card, datasetId: "ds_b", fileName: "b.csv" };
    // Two cards with IDENTICAL fallback text but different ids/datasets — e.g.
    // a live-injected card plus a rehydrated card for a second upload.
    useAssistantStore.setState({
      messages: [
        { id: "msg_1", who: "assistant", text: "EDA checklist", t: "12:00", stage: 1, card },
      ],
    });
    useAssistantStore
      .getState()
      .mergeMessages([
        { id: "msg_2", who: "assistant", text: "EDA checklist", t: "12:01", stage: 1, card: otherCard },
      ]);
    expect(useAssistantStore.getState().messages.map((m) => m.id)).toEqual(["msg_1", "msg_2"]);
  });

  it("card messages still dedupe by id", () => {
    const card = {
      version: 1,
      datasetId: "ds_a",
      fileName: "a.csv",
      intro: "Four questions:",
      items: [],
    };
    const msg = { id: "msg_1", who: "assistant" as const, text: "EDA checklist", t: "12:00", stage: 1, card };
    useAssistantStore.getState().mergeMessages([msg]);
    useAssistantStore.getState().mergeMessages([msg]);
    expect(useAssistantStore.getState().messages).toHaveLength(1);
  });

  it("a card does not block a plain message that shares its fallback text", () => {
    const card = {
      version: 1,
      datasetId: "ds_a",
      fileName: "a.csv",
      intro: "Four questions:",
      items: [],
    };
    useAssistantStore.setState({
      messages: [
        { id: "msg_1", who: "assistant", text: "same text", t: "12:00", stage: 1, card },
      ],
    });
    useAssistantStore.getState().mergeMessages([hist("msg_2", "same text", 1)]);
    expect(useAssistantStore.getState().messages).toHaveLength(2);
  });
});

describe("assistantStore pushAssistantCard", () => {
  it("appends a complete message and is idempotent by id", () => {
    const msg: ChatMessage = {
      id: "msg_card",
      who: "assistant",
      text: "EDA checklist",
      t: "12:00",
      stage: 1,
      card: { version: 1, datasetId: "ds", fileName: "f.csv", intro: "x", items: [] },
    };
    useAssistantStore.getState().pushAssistantCard(msg);
    useAssistantStore.getState().pushAssistantCard(msg);
    expect(useAssistantStore.getState().messages).toHaveLength(1);
    expect(useAssistantStore.getState().messages[0].card?.datasetId).toBe("ds");
  });
});
