/**
 * The UI store — ephemeral interface state with no server semantics: the chat
 * composer draft, a registry of curated pending answers (replaces the
 * window.__glamliPendingAnswers escape hatch), and a one-shot composer-seed
 * request (replaces onSeedComposer). Not persisted.
 */
import { create } from "zustand";

interface UiState {
  composerDraft: string;
  /** Curated replies keyed by exact question text (consumed once on send). */
  pendingAnswers: Record<string, string>;
  /** When set, the ChatPanel fills the composer with this text and focuses it. */
  composerSeed: string | null;
  /** One-shot counter: bumping it asks the ChatPanel to wiggle the composer box. Kept
   *  separate from composerSeed on purpose — a bare seed (the Setup/Run "Ask about this"
   *  pills) must NOT shake the box; only callers that also want the nudge bump this. */
  composerWiggleNonce: number;
  /** Point-and-ask: while true, clicking anything in the main panel seeds a question
   *  about it instead of activating it. */
  askMode: boolean;
  /** Hints the user dismissed this session, keyed by a caller-chosen id (e.g. a column
   *  key). Session-scoped and unpersisted, so a dismissal lasts the session and no
   *  longer — enough to stop re-nagging on every re-render. */
  dismissedHints: Record<string, boolean>;

  setComposerDraft: (text: string) => void;
  registerPendingAnswer: (question: string, answer: string) => void;
  takePendingAnswer: (question: string) => string | undefined;
  seedComposer: (text: string) => void;
  consumeComposerSeed: () => void;
  bumpComposerWiggle: () => void;
  setAskMode: (v: boolean) => void;
  toggleAskMode: () => void;
  dismissHint: (id: string) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  composerDraft: "",
  pendingAnswers: {},
  composerSeed: null,
  composerWiggleNonce: 0,
  askMode: false,
  dismissedHints: {},

  setComposerDraft: (composerDraft) => set({ composerDraft }),
  dismissHint: (id) =>
    set((s) => ({ dismissedHints: { ...s.dismissedHints, [id]: true } })),

  registerPendingAnswer: (question, answer) =>
    set((s) => ({ pendingAnswers: { ...s.pendingAnswers, [question]: answer } })),

  takePendingAnswer: (question) => {
    const answer = get().pendingAnswers[question];
    if (answer === undefined) return undefined;
    set((s) => {
      const next = { ...s.pendingAnswers };
      delete next[question];
      return { pendingAnswers: next };
    });
    return answer;
  },

  seedComposer: (text) => set({ composerSeed: text, composerDraft: text }),
  consumeComposerSeed: () => set({ composerSeed: null }),
  bumpComposerWiggle: () => set((s) => ({ composerWiggleNonce: s.composerWiggleNonce + 1 })),

  setAskMode: (askMode) => set({ askMode }),
  toggleAskMode: () => set((s) => ({ askMode: !s.askMode })),
}));
