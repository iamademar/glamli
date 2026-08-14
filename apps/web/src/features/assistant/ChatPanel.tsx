/**
 * The persistent GLAMLI assistant panel, ported from chat.jsx ChatPanel. Reads
 * messages/streaming from the assistant store and the composer draft from the
 * UI store; sending routes through useChat. Stage-scoped feed (only messages
 * tagged with the current stage, plus untagged ones, render).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { stageFromPath } from "@/app/stages";
import { Icon } from "@/components/Icon";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useAssistantStore } from "@/store/assistantStore";
import { useUiStore } from "@/store/uiStore";

import { nextScrollTop } from "./chatScroll";
import { Message } from "./Message";
import { ThinkingBubble } from "./ThinkingBubble";
import { useAskMode } from "./useAskMode";
import { useChat } from "./useChat";

export function ChatPanel() {
  const location = useLocation();
  const stage = stageFromPath(location.pathname);
  const { send } = useChat();
  const { track } = useTelemetry();

  const messages = useAssistantStore((s) => s.messages);
  const streaming = useAssistantStore((s) => s.streaming);
  // Boolean selector → the panel only re-renders when the counter crosses zero,
  // not on each overlapping increment.
  const thinking = useAssistantStore((s) => s.pendingCount > 0);
  const clear = useAssistantStore((s) => s.clear);

  const draft = useUiStore((s) => s.composerDraft);
  const setDraft = useUiStore((s) => s.setComposerDraft);
  const composerSeed = useUiStore((s) => s.composerSeed);
  const consumeComposerSeed = useUiStore((s) => s.consumeComposerSeed);
  const composerWiggleNonce = useUiStore((s) => s.composerWiggleNonce);
  const askMode = useUiStore((s) => s.askMode);
  const toggleAskMode = useUiStore((s) => s.toggleAskMode);

  // The composer nudge. The wiggle is triggered explicitly (not off composerSeed) on
  // purpose: the store is also seeded by the "Ask about this" pills in Setup/Run, and those
  // shouldn't shake the box. Only callers whose user is looking out at the page rather than
  // at the composer ask for the nudge — a point-and-ask pick, or an Explore follow-up pill
  // (via the composerWiggleNonce below).
  const [wiggle, setWiggle] = useState(false);
  const wiggleRafRef = useRef<number | null>(null);
  const triggerWiggle = useCallback(() => {
    // Off→on across a frame so a second trigger restarts the animation instead of being
    // swallowed (re-adding an already-present class does not re-trigger it).
    setWiggle(false);
    if (wiggleRafRef.current != null) cancelAnimationFrame(wiggleRafRef.current);
    wiggleRafRef.current = requestAnimationFrame(() => {
      wiggleRafRef.current = null;
      setWiggle(true);
    });
  }, []);
  const onAskPicked = useCallback(
    (question: string) => {
      track("assistant.point_and_ask", { question });
      triggerWiggle();
    },
    [track, triggerWiggle],
  );
  useEffect(
    () => () => {
      if (wiggleRafRef.current != null) cancelAnimationFrame(wiggleRafRef.current);
    },
    [],
  );
  useAskMode(onAskPicked);

  // An Explore follow-up pill seeds the composer and bumps composerWiggleNonce to ask for
  // the nudge. Skip the initial mount (nonce starts at 0) so the box doesn't shake on load.
  const prevWiggleNonceRef = useRef(composerWiggleNonce);
  useEffect(() => {
    if (composerWiggleNonce !== prevWiggleNonceRef.current) {
      prevWiggleNonceRef.current = composerWiggleNonce;
      triggerWiggle();
    }
  }, [composerWiggleNonce, triggerWiggle]);

  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Whether the user is at (or near) the bottom of the feed. New content only
  // auto-scrolls when they are — scrolling up to read history must not get
  // yanked back down by a streaming chunk or a re-sent checklist card.
  const nearBottomRef = useRef(true);
  // The message id whose top has already been pinned under the header. Keyed by id so
  // a long reply pins ONCE and then holds still: subsequent streaming chunks grow the
  // text downward without yanking the reader back to the top on every chunk.
  const pinnedMsgIdRef = useRef<string | null>(null);
  // Bumped by doSend. The near-bottom guard below exists to stop INCOMING content from
  // yanking a reader out of history; a turn the user just sent is the opposite case —
  // they need to see it land, wherever they happened to be scrolled. State (not a bare
  // ref) so the bump itself re-runs the effect, even if the message it scrolls to has
  // already been measured under a previous id.
  const [sendNonce, setSendNonce] = useState(0);
  const prevSendNonceRef = useRef(sendNonce);

  // Stage-scoped feed (matches the prototype's filter). Derived before the autoscroll
  // effect because the effect needs the last visible message's id to measure it.
  const visible = messages
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.stage == null || m.stage === stage);
  const lastIdx = visible.length > 0 ? visible[visible.length - 1].i : -1;
  const lastVisible = visible.length > 0 ? visible[visible.length - 1].m : undefined;
  const lastVisibleId = lastVisible?.id;

  // Autoscroll the feed as messages stream in (and when the thinking bubble
  // appears/disappears, so it scrolls into view) — but only if the user was
  // already near the bottom. A message taller than the panel is anchored by its TOP
  // (just under the header) rather than its bottom, so the reader starts at its first
  // line instead of landing mid-message; see chatScroll.nextScrollTop.
  //
  // A send overrides both guards below: the user asked for this turn, so the feed must
  // show it landing even if they were reading history at the time.
  useEffect(() => {
    const forced = sendNonce !== prevSendNonceRef.current;
    prevSendNonceRef.current = sendNonce;

    const feed = feedRef.current;
    if (!feed || (!nearBottomRef.current && !forced)) return;

    // Already pinned this message — hold still while it streams.
    if (!forced && lastVisibleId != null && pinnedMsgIdRef.current === lastVisibleId) return;

    const el = lastVisibleId
      ? feed.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(lastVisibleId)}"]`)
      : null;
    if (!el) {
      feed.scrollTop = feed.scrollHeight;
      return;
    }

    // Rect deltas, not offsetTop: neither .panel-body nor .chat-feed is positioned,
    // so offsetParent is not the scroll container.
    const feedRect = feed.getBoundingClientRect();
    const msgRect = el.getBoundingClientRect();
    const target = nextScrollTop({
      scrollTop: feed.scrollTop,
      scrollHeight: feed.scrollHeight,
      clientHeight: feed.clientHeight,
      messageOffset: msgRect.top - feedRect.top,
      messageHeight: msgRect.height,
    });
    feed.scrollTop = target;

    // Remember the pin only when we actually pinned (i.e. didn't just follow the
    // bottom), so a message that fits can still track the bottom as it grows.
    const followedBottom = target >= Math.max(0, feed.scrollHeight - feed.clientHeight);
    pinnedMsgIdRef.current = followedBottom ? null : (lastVisibleId ?? null);
  }, [messages, streaming, thinking, lastVisibleId, sendNonce]);

  // When the composer is seeded (escape hatch), focus + caret to the START and scroll to
  // the top — so a multi-line seed (e.g. the "Discuss with assistant" template, which quotes
  // the interpretation back) opens showing its first line rather than scrolled to the bottom.
  useEffect(() => {
    if (composerSeed != null && textareaRef.current) {
      const el = textareaRef.current;
      el.focus();
      el.setSelectionRange(0, 0);
      el.scrollTop = 0;
      consumeComposerSeed();
    }
  }, [composerSeed, consumeComposerSeed]);

  const doSend = () => {
    if (!draft.trim()) return;
    send(draft.trim());
    setDraft("");
    // Re-attach to the bottom: this both unblocks the scroll to the message just sent
    // and re-arms follow-the-bottom for the reply that streams in next, which is what
    // a user expects after sending. Scrolling up again detaches as usual.
    nearBottomRef.current = true;
    setSendNonce((n) => n + 1);
  };

  // Suppress the standalone thinking bubble the instant a real assistant bubble
  // exists but is still empty — that bubble already shows its own dots (see
  // Message). This makes the thinking → streaming handoff atomic in a single
  // render, so the two dot-clusters never overlap regardless of stopThinking
  // timing.
  const tailIsEmptyAssistantStreaming =
    streaming && lastVisible?.who === "assistant" && lastVisible.text === "";
  const showThinking = thinking && !tailIsEmptyAssistantStreaming;

  return (
    <aside
      aria-label="Chat assistant"
      style={{
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        minHeight: 0,
        height: "100%",
        overflow: "hidden",
        position: "relative",
        background: "var(--paper)",
        borderRight: "1px solid var(--line)",
      }}
    >
      {/* Ask-mode only listens on the main panel, so clicking in here does nothing. Dim
          the panel while armed to say so. Purely visual: aria-hidden with nothing
          focusable inside, since the toggle's aria-pressed already announces the state.
          The toggle itself stays clickable above the veil (see .composer-hints z-index)
          so there's a visible way out besides Esc. */}
      {askMode && (
        <div className="ask-panel-veil" aria-hidden="true">
          <div className="ask-panel-veil-msg">
            Click anything on the page to ask about it
            <span className="small">Esc to cancel</span>
          </div>
        </div>
      )}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-2)",
          padding: "14px 18px",
          borderBottom: "1px solid var(--line)",
          flexShrink: 0,
        }}
      >
        <div>
          <div
            style={{
              fontSize: "var(--text-section)",
              fontWeight: "var(--weight-semibold)",
            }}
          >
            Assistant
          </div>
          <div style={{ fontSize: "var(--text-hint-size)", color: "var(--ink-faint)" }}>
            Stage {stage} of 5 · ask anything about this step.
          </div>
        </div>
        <button
          type="button"
          title="New conversation"
          onClick={() => clear()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 30,
            height: 30,
            padding: 0,
            border: "1px solid transparent",
            borderRadius: "var(--radius-sm)",
            background: "transparent",
            color: "var(--ink-muted)",
            cursor: "pointer",
          }}
        >
          <Icon name="refresh" size={15} />
        </button>
      </div>

      <div
        ref={feedRef}
        data-chat-feed=""
        style={{ flex: 1, minHeight: 0, overflow: "auto" }}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
      >
        <div className="chat-feed">
          {visible.map(({ m, i }) => (
            <Message
              key={m.id}
              msg={m}
              streaming={
                streaming && i === lastIdx && i === messages.length - 1 && m.who === "assistant"
              }
            />
          ))}
          {showThinking && <ThinkingBubble />}
        </div>
      </div>

      <div
        className="composer"
        style={{
          padding: "12px 14px",
          borderTop: "1px solid var(--line)",
          background: "var(--paper)",
          flexShrink: 0,
        }}
      >
        {/* .composer-box keeps its class: the rAF "wiggle" nudge is a CSS keyframe
            animation keyed to .is-wiggling, and onAnimationEnd depends on it firing. */}
        <div
          className={"composer-box" + (wiggle ? " is-wiggling" : "")}
          onAnimationEnd={() => setWiggle(false)}
          style={{
            background: "var(--paper)",
            border: "1px solid var(--line-strong)",
            borderRadius: "var(--radius-sm)",
            padding: "10px 10px 8px 12px",
          }}
        >
          <textarea
            ref={textareaRef}
            placeholder="Ask about anything on this page"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                doSend();
              }
            }}
            rows={1}
          />
          <div className="composer-row">
            <button
              className={"btn btn-icon btn-sm " + (draft.trim() ? "btn-primary" : "")}
              disabled={!draft.trim()}
              onClick={doSend}
              title="Send (Enter)"
            >
              <Icon name="arrow-up" size={14} />
            </button>
          </div>
        </div>
        <div
          className="row small muted composer-hints"
          style={{ justifyContent: "space-between", marginTop: 8, padding: "0 4px" }}
        >
          <span>
            Press <span className="kbd">Enter</span> to send
          </span>
          {/* Point-and-ask lives here rather than in the icon row so its label is visible:
              the mode is otherwise undiscoverable. The visible text is the accessible name,
              so deliberately no aria-label. Clicking it arms the mode; the next click on the
              page writes a question into the composer for review and does not send it
              (see useAskMode). */}
          <button
            type="button"
            className={"btn btn-sm ask-toggle" + (askMode ? " is-on" : "")}
            aria-pressed={askMode}
            title={
              askMode
                ? "Click anything on screen to ask about it (Esc to cancel)"
                : "Point and ask. Click anything on screen to ask about it"
            }
            onClick={() => toggleAskMode()}
          >
            <Icon name="help" size={14} />
            Click and ask
          </button>
        </div>
      </div>
    </aside>
  );
}
