/**
 * Chat orchestration hook — the idiomatic replacement for app-core.jsx's onSend
 * + stream-intro effects. Exposes { send } and auto-fires each stage's intro the
 * first time it is seen. Streaming uses the async-generator chunker so an unmount
 * cancels cleanly.
 *
 * `send` routes a user turn to the real assistant: `POST /api/chat` (the agent layer,
 * grounded in verified dataset facts + conversation history). Curated "pending"
 * answers — seeded by UI escape hatches like the refusal-banner "Explain in chat"
 * button — still take precedence and stream locally without a round-trip.
 */
import { useCallback, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

import { sendChat } from "@/api/chat";
import { stageFromPath, stageKeyOf } from "@/app/stages";
import { streamText } from "@/lib/streamText";
import { useAssistantStore } from "@/store/assistantStore";
import { useSchema } from "@/store/useSchema";
import { useSessionStore } from "@/store/sessionStore";
import { useUiStore } from "@/store/uiStore";
import { useWorkflowStore } from "@/store/workflowStore";

import { captureScreenContext } from "./screenContext";
import { introChunkSize, introForStage } from "./stageIntros";

// Shown when the backend assistant is unreachable. Visible (not silent) because the
// turn was user-initiated — the composer must never appear to hang.
const CHAT_FALLBACK =
  "Sorry — I couldn't reach the assistant just now. Please try again in a moment.";

export function useChat() {
  const location = useLocation();
  const stage = stageFromPath(location.pathname);
  const schema = useSchema();
  const targetCol = useWorkflowStore((s) => s.targetCol);
  const taskType = useWorkflowStore((s) => s.taskType);

  const pushUser = useAssistantStore((s) => s.pushUser);
  const beginAssistant = useAssistantStore((s) => s.beginAssistant);
  const setMessageText = useAssistantStore((s) => s.setMessageText);
  const setStreaming = useAssistantStore((s) => s.setStreaming);
  const startThinking = useAssistantStore((s) => s.startThinking);
  const stopThinking = useAssistantStore((s) => s.stopThinking);
  const markIntroShown = useAssistantStore((s) => s.markIntroShown);
  const hasShownIntro = useAssistantStore((s) => s.hasShownIntro);
  const takePendingAnswer = useUiStore((s) => s.takePendingAnswer);

  const studySessionId = useSessionStore((s) => s.studySessionId);
  const datasetId = useSessionStore((s) => s.datasetId);

  // Track the active stream so we can abort on unmount / new stream.
  const abortRef = useRef<AbortController | null>(null);
  // True while a sendChat round-trip is in flight (holding a thinking increment).
  // Lets the unmount cleanup release the indicator if the request is abandoned.
  const chatPendingRef = useRef(false);
  // The intro stream is a one-shot per stage; it must survive a StrictMode
  // double-mount (whose first unmount would otherwise abort it and strand the
  // bubble at "Hi!"), so the unmount cleanup skips aborting this controller.
  const introAbortRef = useRef<AbortController | null>(null);

  // Resolves true if the stream ran to completion, false if it was aborted
  // (e.g. a StrictMode unmount or a newer stream superseding this one).
  const stream = useCallback(
    async (full: string, chunkSize: number, isIntro = false): Promise<boolean> => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (isIntro) introAbortRef.current = controller;
      const id = beginAssistant(stage);
      setStreaming(true);
      try {
        for await (const slice of streamText(full, { chunkSize, signal: controller.signal })) {
          setMessageText(id, slice);
        }
        if (!controller.signal.aborted) setMessageText(id, full);
      } finally {
        if (!controller.signal.aborted) setStreaming(false);
      }
      return !controller.signal.aborted;
    },
    [beginAssistant, setMessageText, setStreaming, stage],
  );

  const send = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      // Snapshot the screen BEFORE anything else, so the context reflects what the
      // participant was looking at when they hit send.
      const screenContext = captureScreenContext();
      pushUser(trimmed, stage);

      // A curated answer (seeded by a UI escape hatch) takes precedence and streams
      // locally — no backend round-trip needed.
      const curated = takePendingAnswer(trimmed);
      if (curated != null) {
        window.setTimeout(() => void stream(curated, 3), 350);
        return;
      }

      // Otherwise ask the real assistant. Without an active session we can't call
      // the backend, so fall back rather than hang.
      if (!studySessionId) {
        window.setTimeout(() => void stream(CHAT_FALLBACK, 3), 350);
        return;
      }
      void (async () => {
        // Signal "coming up with a response" for the whole round-trip; the
        // thinking indicator hands off to the streaming bubble below. Decremented
        // in `finally` (covers both arms) before stream() creates the bubble.
        startThinking();
        chatPendingRef.current = true;
        let full = CHAT_FALLBACK;
        try {
          const { reply } = await sendChat({
            message: trimmed,
            studySessionId,
            datasetId: datasetId ?? undefined,
            stage: stageKeyOf(stage),
            screenContext: screenContext || undefined,
          });
          full = reply;
        } catch {
          full = CHAT_FALLBACK;
        } finally {
          chatPendingRef.current = false;
          stopThinking();
        }
        await stream(full, 3);
      })();
    },
    [pushUser, stage, takePendingAnswer, stream, studySessionId, datasetId, startThinking, stopThinking],
  );

  // Fire the stage intro once per stage (guarded by shownIntros). Marking the
  // guard before streaming keeps a StrictMode double-mount from starting a
  // second bubble; the intro stream itself is exempt from the unmount-abort
  // below, so it runs to completion on the first mount.
  useEffect(() => {
    const key = "stage-" + stage;
    if (hasShownIntro(key)) return;
    const intro = introForStage(stage, { schema, targetCol, taskType });
    if (intro == null) return;
    markIntroShown(key);
    void stream(intro, introChunkSize(stage), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, schema, targetCol, taskType]);

  // Abort any in-flight stream on unmount — except a one-shot stage intro,
  // which must finish despite the StrictMode double-mount. Also release a thinking
  // increment held by a still-pending sendChat so the indicator can't strand on
  // (the request's own `finally` won't run for an abandoned mount).
  useEffect(
    () => () => {
      if (abortRef.current && abortRef.current !== introAbortRef.current) {
        abortRef.current.abort();
      }
      if (chatPendingRef.current) {
        chatPendingRef.current = false;
        stopThinking();
      }
    },
    [stopThinking],
  );

  return { send };
}
