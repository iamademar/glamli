/**
 * A single chat message, ported from chat.jsx Message. Renders the typing dots
 * while an assistant bubble is still empty + streaming, the EDA checklist card
 * for structured card messages, else the sanitized markdown. The message id is
 * stamped on the element so the buried-card re-send check can locate it.
 */
import type { ChatMessage } from "@/store/assistantStore";

import { EdaChecklistCard } from "./EdaChecklistCard";
import { Markdown } from "./Markdown";

export function Message({ msg, streaming }: { msg: ChatMessage; streaming: boolean }) {
  return (
    <div className={"msg " + msg.who} data-msg-id={msg.id}>
      <div className="msg-meta">
        {msg.who === "assistant" ? (
          <span style={{ fontWeight: 600, color: "var(--text)" }}>GLAMLI</span>
        ) : (
          <span>You</span>
        )}
        {msg.t && <span>· {msg.t}</span>}
      </div>
      <div className="msg-bubble">
        {streaming && !msg.text ? (
          <span>
            <span className="typing-dot"></span>
            <span className="typing-dot"></span>
            <span className="typing-dot"></span>
          </span>
        ) : msg.card ? (
          <EdaChecklistCard card={msg.card} />
        ) : (
          <Markdown text={msg.text} />
        )}
      </div>
    </div>
  );
}
