/**
 * The EDA checklist check-off store — which of the four questions the user has
 * visited, per dataset. The card in the chat panel reads its ✓ ticks live from
 * here (they are never baked into the persisted message), and the Explore tabs
 * mark items visited. Progress is keyed by datasetId, so a new upload's card
 * naturally starts unchecked while older cards keep their own progress, and it
 * is persisted to sessionStorage (same pattern as the workflow store) so a
 * refresh keeps ticks. The "!"/"○" initial rendering is NOT tracked here — it is
 * derived from the card payload's `attention` flag; this store only records
 * which items are done.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { EdaItemKey } from "@/api/edaChecklists";
import { emit } from "@/lib/telemetryClient";

export type EdaProgress = Partial<Record<EdaItemKey, boolean>>;

interface EdaChecklistState {
  /** datasetId → which of the four items have been visited. */
  progress: Record<string, EdaProgress>;

  /**
   * Mark an item's surface as visited for a dataset. Emits
   * `eda_checklist.item_checked` and returns true only on the first visit, so
   * callers can trigger the buried-card re-send check exactly once per real
   * check-off.
   */
  markVisited: (datasetId: string, key: EdaItemKey) => boolean;
  isDone: (datasetId: string, key: EdaItemKey) => boolean;
  reset: () => void;
}

export const useEdaChecklistStore = create<EdaChecklistState>()(
  persist(
    (set, get) => ({
      progress: {},

      markVisited: (datasetId, key) => {
        const s = get();
        if (s.progress[datasetId]?.[key]) return false;
        set({
          progress: {
            ...s.progress,
            [datasetId]: { ...s.progress[datasetId], [key]: true },
          },
        });
        emit("eda_checklist.item_checked", { item: key, datasetId }, { stage: "upload" });
        return true;
      },

      isDone: (datasetId, key) => Boolean(get().progress[datasetId]?.[key]),

      reset: () => set({ progress: {} }),
    }),
    {
      name: "glamli_web_eda_checklist",
      storage: createJSONStorage(() => sessionStorage),
      partialize: (s) => ({ progress: s.progress }),
    },
  ),
);
