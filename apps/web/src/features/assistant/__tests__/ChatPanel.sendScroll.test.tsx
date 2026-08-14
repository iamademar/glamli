/**
 * Sending must always scroll the feed to the turn just sent.
 *
 * The feed's autoscroll is gated on the user being near the bottom, so a streaming
 * chunk can't yank someone out of the history they are reading. That guard used to
 * apply to the user's OWN send too: on a long thread, scrolled up, hitting Enter left
 * the feed exactly where it was and the message appeared not to have been sent. A send
 * is an explicit action and overrides the guard; incoming content still respects it.
 *
 * jsdom has no layout (every element measures zero), so the feed's geometry is stubbed
 * per element the way resendChecklist.test.ts does, and the assertions are about where
 * scrollTop lands rather than about pixels the browser would have computed.
 */
import { act } from "react";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen } from "@testing-library/react";

import { useAssistantStore, type ChatMessage } from "@/store/assistantStore";
import { renderWithProviders, resetStores } from "@/test/renderWithProviders";

import { ChatPanel } from "../ChatPanel";

const SCROLL_HEIGHT = 2000;
const CLIENT_HEIGHT = 600;
const MAX_SCROLL = SCROLL_HEIGHT - CLIENT_HEIGHT;
/** Well above the bottom, and further than the 120px near-bottom threshold. */
const SCROLLED_UP = 200;

const msg = (id: string, who: ChatMessage["who"], text: string): ChatMessage => ({
  id,
  who,
  text,
  t: "12:00",
  stage: 1,
});

/** A thread long enough that the panel scrolls. */
function seedLongThread(): void {
  useAssistantStore.setState({
    messages: Array.from({ length: 12 }, (_, i) =>
      msg(`seed${i}`, i % 2 === 0 ? "assistant" : "user", `history message ${i}`),
    ),
  });
}

/**
 * Give the feed a scrollable geometry and park the user up in the history. jsdom does
 * NOT fire scroll events for a programmatic scrollTop assignment, so the event that
 * updates the panel's near-bottom ref is dispatched explicitly.
 */
function scrollUp(feed: HTMLElement): void {
  Object.defineProperty(feed, "scrollHeight", { value: SCROLL_HEIGHT, configurable: true });
  Object.defineProperty(feed, "clientHeight", { value: CLIENT_HEIGHT, configurable: true });
  feed.scrollTop = SCROLLED_UP;
  fireEvent.scroll(feed);
}

/** The measured tail message: short enough to fit, so the feed follows the bottom. */
function stubTailRects(feed: HTMLElement): void {
  feed.getBoundingClientRect = () =>
    ({ top: 0, bottom: CLIENT_HEIGHT, height: CLIENT_HEIGHT }) as DOMRect;
  for (const el of feed.querySelectorAll<HTMLElement>("[data-msg-id]")) {
    el.getBoundingClientRect = () => ({ top: 120, bottom: 220, height: 100 }) as DOMRect;
  }
}

function getFeed(): HTMLElement {
  const feed = document.querySelector<HTMLElement>("[data-chat-feed]");
  if (!feed) throw new Error("chat feed not found");
  return feed;
}

describe("ChatPanel send autoscroll", () => {
  beforeEach(() => {
    resetStores();
    seedLongThread();
  });
  afterEach(() => {
    resetStores();
  });

  it("scrolls to the sent message even when the user was reading history", () => {
    renderWithProviders(<ChatPanel />, { route: "/projects/p1/upload" });
    const feed = getFeed();
    scrollUp(feed);
    expect(feed.scrollTop).toBe(SCROLLED_UP);

    const box = screen.getByPlaceholderText(/ask about anything on this page/i);
    fireEvent.change(box, { target: { value: "why is pdays -1?" } });
    stubTailRects(feed);
    fireEvent.keyDown(box, { key: "Enter" });

    expect(feed.scrollTop).toBe(MAX_SCROLL);
  });

  it("scrolls the same way when the send button is clicked", () => {
    renderWithProviders(<ChatPanel />, { route: "/projects/p1/upload" });
    const feed = getFeed();
    scrollUp(feed);

    const box = screen.getByPlaceholderText(/ask about anything on this page/i);
    fireEvent.change(box, { target: { value: "what does y mean?" } });
    stubTailRects(feed);
    // The send button carries an icon, not a text label.
    fireEvent.click(screen.getByTitle("Send (Enter)"));

    expect(feed.scrollTop).toBe(MAX_SCROLL);
  });

  it("leaves the feed alone for incoming content while the user reads history", () => {
    renderWithProviders(<ChatPanel />, { route: "/projects/p1/upload" });
    const feed = getFeed();
    scrollUp(feed);
    stubTailRects(feed);

    // An assistant turn arriving on its own must not yank the reader down.
    act(() => {
      useAssistantStore.setState((s) => ({
        messages: [...s.messages, msg("incoming", "assistant", "a proactive note")],
      }));
    });

    expect(feed.scrollTop).toBe(SCROLLED_UP);
  });

  it("follows the assistant's reply after a send re-attaches the feed", () => {
    renderWithProviders(<ChatPanel />, { route: "/projects/p1/upload" });
    const feed = getFeed();
    scrollUp(feed);

    const box = screen.getByPlaceholderText(/ask about anything on this page/i);
    fireEvent.change(box, { target: { value: "explain the target column" } });
    stubTailRects(feed);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(feed.scrollTop).toBe(MAX_SCROLL);

    // The reply streaming in afterwards should keep the feed pinned to the bottom,
    // since sending re-armed follow-the-bottom.
    feed.scrollTop = SCROLLED_UP;
    act(() => {
      useAssistantStore.setState((s) => ({
        messages: [...s.messages, msg("reply", "assistant", "y is the subscription outcome")],
      }));
    });
    stubTailRects(feed);

    expect(feed.scrollTop).toBe(MAX_SCROLL);
  });
});
