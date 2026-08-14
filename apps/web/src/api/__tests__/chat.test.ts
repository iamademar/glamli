/**
 * wireToChatMessage — maps a persisted transcript row (GET /api/chat-messages)
 * into the in-memory chat-panel shape used to re-hydrate after a refresh.
 */
import { describe, expect, it } from "vitest";

import { wireToChatMessage, type ChatMessageWire } from "@/api/chat";

const BASE: ChatMessageWire = {
  id: "msg_1",
  role: "assistant",
  stage: "domain",
  content: "Here's what I found.",
  createdAt: "2026-01-01T12:00:00Z",
};

describe("wireToChatMessage", () => {
  it("maps role→who, content→text, and stage-key→stage-number", () => {
    const m = wireToChatMessage(BASE);
    expect(m.id).toBe("msg_1");
    expect(m.who).toBe("assistant");
    expect(m.text).toBe("Here's what I found.");
    expect(m.stage).toBe(2); // "domain" → 2
    expect(typeof m.t).toBe("string");
    expect(m.t.length).toBeGreaterThan(0);
  });

  it("maps a user row to who='user'", () => {
    expect(wireToChatMessage({ ...BASE, role: "user" }).who).toBe("user");
  });

  it("treats a non-user role (e.g. system) as assistant narration", () => {
    expect(wireToChatMessage({ ...BASE, role: "system" }).who).toBe("assistant");
  });

  it("keeps stage null when the row has no stage", () => {
    expect(wireToChatMessage({ ...BASE, stage: null }).stage).toBeNull();
  });

  it("falls back stage to Upload (1) for an unknown stage key", () => {
    expect(wireToChatMessage({ ...BASE, stage: "mystery" }).stage).toBe(1);
  });

  it("parses an eda_checklist row into a card with a plain-text fallback", () => {
    const content = JSON.stringify({
      version: 1,
      datasetId: "dataset_1",
      fileName: "bank-full.csv",
      intro: "Four questions:",
      items: [
        {
          key: "contents",
          question: "What information is in the dataset?",
          facts: ["45,211 rows and 17 columns."],
          attention: false,
          link: "overview",
        },
      ],
    });
    const m = wireToChatMessage({ ...BASE, kind: "eda_checklist", content });
    expect(m.card?.datasetId).toBe("dataset_1");
    expect(m.card?.items[0].key).toBe("contents");
    expect(m.text).toBe("EDA checklist for `bank-full.csv`");
  });

  it("falls back to plain text when an eda_checklist row is malformed", () => {
    const m = wireToChatMessage({ ...BASE, kind: "eda_checklist", content: "not json {" });
    expect(m.card).toBeUndefined();
    expect(m.text).toBe("not json {");
  });

  it("ignores kind for ordinary chat rows", () => {
    const m = wireToChatMessage({ ...BASE, kind: "chat" });
    expect(m.card).toBeUndefined();
    expect(m.text).toBe("Here's what I found.");
  });
});
