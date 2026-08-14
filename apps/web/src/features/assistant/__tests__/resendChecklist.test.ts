/**
 * maybeResendChecklist — the buried-card re-send. Appends a client-only copy of
 * the checklist card iff the newest copy is scrolled out of the chat feed's
 * view and is not already the last message. Copies carry local ids (never
 * persisted) and reuse the same card payload so live ticks stay identical.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EdaChecklist } from "@/api/edaChecklists";
import { useAssistantStore, type ChatMessage } from "@/store/assistantStore";

import { CHAT_FEED_ATTR, MSG_ID_ATTR, maybeResendChecklist } from "../resendChecklist";

const emit = vi.fn();
vi.mock("@/lib/telemetryClient", () => ({
  emit: (...a: unknown[]) => emit(...a),
}));

const CARD: EdaChecklist = {
  version: 1,
  datasetId: "ds1",
  fileName: "bank-full.csv",
  intro: "Four questions:",
  items: [],
};

const cardMsg = (id: string): ChatMessage => ({
  id,
  who: "assistant",
  text: "EDA checklist for `bank-full.csv`",
  t: "12:00",
  stage: 1,
  card: CARD,
});

const chatMsg = (id: string, text: string): ChatMessage => ({
  id,
  who: "assistant",
  text,
  t: "12:01",
  stage: 1,
});

/** Build the feed + message DOM the visibility check queries, with controlled
 * rects. jsdom has no layout, so getBoundingClientRect is stubbed per element. */
function mountDom(messageId: string, opts: { visible: boolean }): void {
  document.body.innerHTML = "";
  const feed = document.createElement("div");
  feed.setAttribute(CHAT_FEED_ATTR, "");
  const el = document.createElement("div");
  el.setAttribute(MSG_ID_ATTR, messageId);
  feed.appendChild(el);
  document.body.appendChild(feed);
  feed.getBoundingClientRect = () =>
    ({ top: 0, bottom: 400, left: 0, right: 300, width: 300, height: 400 }) as DOMRect;
  el.getBoundingClientRect = () =>
    opts.visible
      ? ({ top: 100, bottom: 200, left: 0, right: 300, width: 300, height: 100 }) as DOMRect
      : ({ top: -300, bottom: -200, left: 0, right: 300, width: 300, height: 100 }) as DOMRect;
}

beforeEach(() => {
  useAssistantStore.getState().clear();
  emit.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("maybeResendChecklist", () => {
  it("appends a local copy and emits resent when the card is buried", () => {
    useAssistantStore.setState({
      messages: [cardMsg("msg_1"), chatMsg("msg_2", "later chat")],
    });
    mountDom("msg_1", { visible: false });

    maybeResendChecklist("ds1");

    const messages = useAssistantStore.getState().messages;
    expect(messages).toHaveLength(3);
    const copy = messages[2];
    expect(copy.id).toMatch(/^local-eda-/); // client-only id — never persisted
    expect(copy.card).toBe(CARD);
    expect(copy.who).toBe("assistant");
    expect(emit).toHaveBeenCalledWith(
      "eda_checklist.resent",
      { datasetId: "ds1" },
      { stage: "upload" },
    );
  });

  it("does nothing when the card is visible", () => {
    useAssistantStore.setState({
      messages: [cardMsg("msg_1"), chatMsg("msg_2", "later chat")],
    });
    mountDom("msg_1", { visible: true });

    maybeResendChecklist("ds1");

    expect(useAssistantStore.getState().messages).toHaveLength(2);
    expect(emit).not.toHaveBeenCalled();
  });

  it("never re-sends when the newest card is already the last message", () => {
    useAssistantStore.setState({
      messages: [chatMsg("msg_0", "earlier chat"), cardMsg("msg_1")],
    });
    mountDom("msg_1", { visible: false }); // even buried (user scrolled up)

    maybeResendChecklist("ds1");

    expect(useAssistantStore.getState().messages).toHaveLength(2);
    expect(emit).not.toHaveBeenCalled();
  });

  it("checks the NEWEST copy — an old buried original with a visible re-send stays quiet", () => {
    useAssistantStore.setState({
      messages: [cardMsg("msg_1"), chatMsg("msg_2", "chat"), cardMsg("local-eda-99"), chatMsg("msg_3", "more chat")],
    });
    // Only the newest copy's element is in the DOM check; make it visible.
    mountDom("local-eda-99", { visible: true });

    maybeResendChecklist("ds1");

    expect(useAssistantStore.getState().messages).toHaveLength(4);
  });

  it("does nothing when no card exists for the dataset", () => {
    useAssistantStore.setState({ messages: [chatMsg("msg_1", "chat")] });
    mountDom("msg_1", { visible: false });

    maybeResendChecklist("ds1");

    expect(useAssistantStore.getState().messages).toHaveLength(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it("treats an unlocatable card element as visible (no spurious re-send)", () => {
    useAssistantStore.setState({
      messages: [cardMsg("msg_1"), chatMsg("msg_2", "later chat")],
    });
    document.body.innerHTML = ""; // panel not mounted at all

    maybeResendChecklist("ds1");

    expect(useAssistantStore.getState().messages).toHaveLength(2);
    expect(emit).not.toHaveBeenCalled();
  });
});
