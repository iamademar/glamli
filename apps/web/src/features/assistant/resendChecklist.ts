/**
 * Buried-card re-send: when an EDA checklist item gets checked off but the
 * newest copy of the card has scrolled out of the chat panel's view, the
 * assistant "re-sends" the card — appends a fresh client-only copy at the bottom
 * of the transcript so the progress update is seen. Copies are never persisted
 * (refresh rehydrates only the original from history) and every copy renders
 * identical live ticks, because done-state lives in the checklist store, not in
 * the message.
 */
import { emit } from "@/lib/telemetryClient";
import { nowTime } from "@/lib/time";
import { useAssistantStore } from "@/store/assistantStore";

/** Stable hooks for the visibility check; stamped by ChatPanel and Message. */
export const CHAT_FEED_ATTR = "data-chat-feed";
export const MSG_ID_ATTR = "data-msg-id";

let localSeq = 0;

/** True when any part of the message's element is inside the feed's viewport.
 * Unlocatable (panel not mounted, unknown id) counts as visible — when we can't
 * tell, not re-sending is the safe default. */
function isMessageVisible(messageId: string): boolean {
  if (typeof document === "undefined") return true;
  const feed = document.querySelector(`[${CHAT_FEED_ATTR}]`);
  const el = document.querySelector(`[${MSG_ID_ATTR}="${messageId}"]`);
  if (!feed || !el) return true;
  const feedRect = feed.getBoundingClientRect();
  const rect = el.getBoundingClientRect();
  return rect.bottom > feedRect.top && rect.top < feedRect.bottom;
}

/**
 * Called after a real check-off transition. Appends a copy of the dataset's
 * checklist card iff the newest copy is buried and is not already the last
 * message (a copy at the bottom can't be more visible than what's there — this
 * also caps rapid successive check-offs at one copy).
 */
export function maybeResendChecklist(datasetId: string): void {
  const store = useAssistantStore.getState();
  const messages = store.messages;

  let newest = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].card?.datasetId === datasetId) {
      newest = i;
      break;
    }
  }
  if (newest < 0) return;
  if (newest === messages.length - 1) return;
  const cardMsg = messages[newest];
  if (isMessageVisible(cardMsg.id)) return;

  localSeq += 1;
  store.pushAssistantCard({
    id: `local-eda-${localSeq}`,
    who: "assistant",
    text: cardMsg.text,
    t: nowTime(),
    stage: cardMsg.stage,
    card: cardMsg.card,
  });
  emit("eda_checklist.resent", { datasetId }, { stage: "upload" });
}
