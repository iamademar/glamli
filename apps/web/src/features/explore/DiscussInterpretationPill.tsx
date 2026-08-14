/**
 * "Discuss with assistant" pill for an AI-interpretation block. Shared by every modal that
 * renders an `.xp-modal-theorized` block (the Explore column modal and the Domain column
 * detail modal's narrative + leakage blocks) so the copy and behaviour can't drift.
 *
 * Must be rendered INSIDE an ExploreModal's children so useSeedChatFromModal's dock hook
 * resolves against the modal's provider (a hook called in the modal component's own body
 * sits above that provider and wouldn't dock). Seeds the composer with the interpretation
 * quoted back; the user sends.
 */
import { useSeedChatFromModal } from "./useSeedChatFromModal";

/** Follow-up message seeded when the user clicks the pill — quotes the interpretation back
 *  so the assistant knows exactly which claim to expand on. */
export const discussInterpretationMessage = (interpretation: string): string =>
  `Explain the AI Interpretation: "${interpretation}"\n\n` +
  "Can you expand on this? What does it mean in practical terms for my prediction?";

export function DiscussInterpretationPill({
  interpretation,
  onClose,
}: {
  interpretation: string;
  onClose: () => void;
}) {
  const seedChat = useSeedChatFromModal(onClose);
  return (
    <button
      type="button"
      className="xp-pill xp-modal-discuss"
      aria-label="Discuss with assistant"
      onClick={() => seedChat(discussInterpretationMessage(interpretation))}
    >
      <span className="xp-pill-q">Discuss with assistant</span>
    </button>
  );
}
