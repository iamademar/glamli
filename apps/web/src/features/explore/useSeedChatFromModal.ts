/**
 * Shared "seed the assistant composer from inside an Explore modal" behaviour.
 *
 * Lifts the seed + wiggle + dock sequence that ChatPills.askInChat used inline so the
 * default "Discuss this AI interpretation" pill (ColumnModal) and the LLM follow-up pills
 * (ChatPills) can't drift apart. Seeding fills the globally-mounted ChatPanel's composer;
 * docking slides the enclosing ExploreModal right to expose that pane. When there's no
 * enclosing modal to dock, falls back to `onClose` (the old close-then-seed behaviour).
 */
import { useUiStore } from "@/store/uiStore";

import { useExploreModalDock } from "./ExploreModal";

export function useSeedChatFromModal(onClose?: () => void): (text: string) => void {
  const seedComposer = useUiStore((s) => s.seedComposer);
  const bumpComposerWiggle = useUiStore((s) => s.bumpComposerWiggle);
  const dock = useExploreModalDock();

  return (text: string): void => {
    seedComposer(text);
    bumpComposerWiggle();
    if (dock) {
      // Inside a modal: keep it open, slide it right, and expose the assistant pane.
      dock();
    } else if (onClose) {
      // No enclosing modal to dock — fall back to close-then-seed.
      onClose();
    }
  };
}
