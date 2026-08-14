/**
 * "Ask a follow-up in chat" pill row.
 *
 * In Explore the questions are LLM-generated and dataset-grounded (fetched via
 * `useExploreQuestions`); elsewhere they are static (Domain's leak primer, Setup's
 * preprocessing row). Clicking one seeds the composer with the question; sending it
 * routes to the real chat agent (`POST /api/chat`), which produces the answer live.
 * (Previously each pill carried a hardcoded answer that was registered as a curated
 * "pending answer" and replayed locally — that is gone.)
 *
 * A pill may send something longer than it displays: pass `{label, message}` instead of
 * a bare string to keep the pill short while the composer receives a fuller, templated
 * question (see Setup's preprocessing row). A bare string uses one text for both.
 *
 * Inside an ExploreModal, clicking a pill also *docks* the modal to the right (exposing the
 * assistant pane) and wiggles the composer, rather than closing the modal — so the column /
 * tile detail stays on screen while the user composes. The `onClose` prop is kept for
 * callers outside a modal, but the docking path no longer calls it.
 */
import { useSeedChatFromModal } from "./useSeedChatFromModal";

/**
 * One pill. A bare string shows and sends the same text (every Explore/Domain caller);
 * the object form shows `label` but seeds the composer with `message`.
 */
export type ChatPillItem = string | { label: string; message: string };

interface ChatPillsProps {
  questions: ChatPillItem[] | undefined;
  label?: string;
  /** True while the questions are still being generated — shows skeleton pills instead
   *  of nothing, so the row reads as "loading" rather than "missing". Defaults to false
   *  so callers that don't track a loading state keep the render-nothing behaviour. */
  loading?: boolean;
  onClose?: () => void;
}

/** Widths for the placeholder pills — varied so the row reads as text, not blocks. */
const SKELETON_PILL_WIDTHS = ["62%", "45%", "54%"];

export function ChatPills({ questions, label, loading, onClose }: ChatPillsProps) {
  const askInChat = useSeedChatFromModal(onClose);

  const hasQuestions = !!questions && questions.length > 0;

  // Still generating and nothing to show yet: keep the labelled shell and shimmer in
  // place of the pills. A settled fetch with no questions still renders nothing.
  if (!hasQuestions && loading) {
    return (
      <div className="xp-pills-wrap" aria-busy="true">
        <div className="xp-pills-label mono">{label || "Ask a follow-up in chat"}</div>
        <div className="xp-pills" aria-label="Loading follow-up questions">
          {SKELETON_PILL_WIDTHS.map((width) => (
            <div key={width} className="skel" style={{ height: 30, width }} />
          ))}
        </div>
      </div>
    );
  }

  if (!hasQuestions) return null;

  return (
    <div className="xp-pills-wrap">
      <div className="xp-pills-label mono">{label || "Ask a follow-up in chat"}</div>
      <div className="xp-pills" role="list">
        {questions.map((q) => {
          // The accessible name follows the VISIBLE label, not the sent message: a screen
          // reader should hear what sighted users read on the pill.
          const label = typeof q === "string" ? q : q.label;
          const message = typeof q === "string" ? q : q.message;
          return (
            <button
              key={label}
              type="button"
              role="listitem"
              className="xp-pill"
              aria-label={"Ask in chat: " + label}
              onClick={() => askInChat(message)}
            >
              <span className="xp-pill-q">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
