/**
 * The shared "GLAMLI is coming up with a response" signifier. Rendered by the
 * chat panel while the assistant store reports a pending turn (an upload being
 * analysed, a chat round-trip in flight) but no bubble text exists yet. Mirrors
 * the assistant branch of Message so it is visually identical to the typing dots
 * shown while a real bubble streams — one consistent indicator across every turn.
 */
export function ThinkingBubble() {
  return (
    <div className="msg assistant" aria-live="polite">
      <div className="msg-meta">
        <span style={{ fontWeight: 600, color: "var(--text)" }}>GLAMLI</span>
      </div>
      <div className="msg-bubble">
        <span>
          <span className="typing-dot"></span>
          <span className="typing-dot"></span>
          <span className="typing-dot"></span>
        </span>
      </div>
    </div>
  );
}
