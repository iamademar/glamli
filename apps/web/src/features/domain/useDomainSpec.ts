/**
 * Domain backend wiring (plan 07, master §8 Stage 2). Real-only: this hook is the
 * bridge between the Domain UI and the two real endpoints.
 *
 *  - `persist(snapshot)` debounces a PUT of the user-confirmed spec, so every change
 *    on the stage is saved and versioned (the backend writes a new version per save).
 *    Fire-and-forget — the client stays the demo authority; a 422/network error is
 *    swallowed (logged) rather than blocking the UI.
 *  - `proposal` holds the Task Framing agent's proposal, fetched once per dataset on
 *    mount. `agent.clarification_requested` telemetry fires when it asks one.
 *
 * Column keys on the stage stay composite (`fileId:col`) so the shared schema and the
 * downstream stages keep working; `plainName` strips the prefix to the real column
 * name the backend validates against.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { fetchChatHistory } from "@/api/chat";
import {
  getColumnDescriptions,
  requestColumnDescriptions,
  requestDomainWelcome,
} from "@/api/columnDescriptions";
import {
  getTaskFramingProposal,
  putDomainSpecification,
  requestProblemSpecification,
  type DomainSpecificationPayload,
  type ProblemSpecification,
} from "@/api/domainSpecifications";
import { queryKeys } from "@/api/queryKeys";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

/** The plain backend column name from a composite `fileId:col` stage key. */
export function plainName(key: string): string {
  const i = key.indexOf(":");
  return i >= 0 ? key.slice(i + 1) : key;
}

const PERSIST_DEBOUNCE_MS = 400;

// --- Chat "thinking…" signifier for the Domain welcome ----------------------
// The Domain welcome is seeded backend-side on /domain entry, then lands in the
// panel a moment later via useStageTranscript's transcript refetch + merge. Show
// the shared assistant thinking dots across that window so the panel isn't blank.
// One increment per datasetId; release is idempotent (decrements only if the id
// still holds one), so the several terminal branches — welcome landed, already
// existed, network failure, unmount — can each release safely without unbalancing
// the count. Mirrors useUpload's acquireThinking/releaseThinking idiom.
const domainThinkingHolders = new Set<string>();
function acquireDomainThinking(key: string): void {
  if (domainThinkingHolders.has(key)) return;
  domainThinkingHolders.add(key);
  useAssistantStore.getState().startThinking();
}
function releaseDomainThinking(key: string): void {
  if (!domainThinkingHolders.delete(key)) return;
  useAssistantStore.getState().stopThinking();
}

/** True if a Domain (stage 2) assistant message is already in the feed — used to
 *  skip the dots when the welcome is already present (post-refresh / later visits). */
function domainWelcomeAlreadyShown(): boolean {
  return useAssistantStore
    .getState()
    .messages.some((m) => m.who === "assistant" && m.stage === 2);
}

export function useDomainSpec(datasetId: string | undefined, fileId: string | undefined) {
  const { track } = useTelemetry();
  const queryClient = useQueryClient();
  const studySessionId = useSessionStore((s) => s.studySessionId);
  const [proposal, setProposal] = useState<ProblemSpecification | null>(null);
  const [seeding, setSeeding] = useState(false);
  // The last-fetched/cached drafted notes, keyed by real column name — retained
  // (not just applied-and-discarded) so "Reset to defaults" can restore a
  // column's note later.
  const [draftedDescriptions, setDraftedDescriptions] = useState<Record<string, string>>({});

  // Debounced PUT: collapse rapid edits into one versioned save.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persist = useCallback(
    (payload: Omit<DomainSpecificationPayload, "studySessionId">) => {
      if (!datasetId || !studySessionId) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void putDomainSpecification(datasetId, { studySessionId, ...payload }).catch(
          (err) => {
            // Client is the demo authority; never block the UI on a save error.
            console.warn("domain-specification save failed", err);
          },
        );
      }, PERSIST_DEBOUNCE_MS);
    },
    [datasetId, studySessionId],
  );

  // Persist immediately, cancelling any pending debounce, and resolve when the PUT
  // completes. Used on "Continue to setup" so the confirmed framing is on the backend
  // before Setup asks the planner for a plan (which 422s without it). A no-op that
  // resolves when there is no real dataset/session.
  const flush = useCallback(
    async (payload: Omit<DomainSpecificationPayload, "studySessionId">): Promise<void> => {
      if (!datasetId || !studySessionId) return;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      await putDomainSpecification(datasetId, { studySessionId, ...payload });
    },
    [datasetId, studySessionId],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // Fetch the agent proposal once per dataset: read the cached recommendation
  // first (instant, no LLM call), and only run the Task Framing agent when no
  // cached proposal exists yet for this dataset.
  useEffect(() => {
    if (!datasetId || !studySessionId) return;
    let cancelled = false;
    const applyProposal = (p: ProblemSpecification) => {
      if (cancelled) return;
      setProposal(p);
      if (p.clarificationRequired && p.clarificationQuestion) {
        track("agent.clarification_requested", {
          agent: "task_framing",
          question: p.clarificationQuestion,
        });
      }
    };
    void getTaskFramingProposal(datasetId)
      .then((cached) => {
        if (cancelled) return;
        if (cached) {
          applyProposal(cached);
          return;
        }
        return requestProblemSpecification({ datasetId, studySessionId, stage: "domain" }).then(
          applyProposal,
        );
      })
      .catch(() => {
        // Silence is acceptable when the assistant is unavailable.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId, studySessionId]);

  // Seed a drafted note per column on entry, once per dataset: read the cached
  // draft first (instant, no LLM call, no welcome dance — the welcome, if any,
  // was already seeded on the original call and is loaded by the normal
  // transcript boot fetch on a revisit), and only run the column-descriptions
  // agent when no cached draft exists yet for this dataset.
  //
  // On a cache miss the full original behavior applies: merges into the
  // assumptions store (only fills columns the user hasn't already documented,
  // never overwrites an edit; keyed by the composite `fileId:col` key the cards
  // use), and also seeds the Domain welcome backend-side. The welcome appears in
  // the panel via useStageTranscript's re-hydrate on entering /domain (a persisted
  // transcript row), so we no longer inject it from here — that injection only fired
  // on the first-ever seed and silently went missing on later navigations.
  //
  // The guard is only *committed* once a fetch resolves, and is reset if the effect is
  // torn down before then. This survives React StrictMode's mount→unmount→remount in
  // dev: the first (cancelled) run resets the guard so the remount retries and applies.
  const seededFor = useRef<string | null>(null);
  // True while the dots are held waiting for the Domain welcome to land in the panel
  // (set after the seed call; the watcher below clears it + releases when it appears).
  const awaitingWelcome = useRef(false);
  useEffect(() => {
    if (!datasetId || !studySessionId || !fileId) return;
    if (seededFor.current === datasetId) return;
    let cancelled = false;

    const applyDescriptions = (descriptions: Record<string, string>) => {
      if (cancelled) return;
      seededFor.current = datasetId; // commit only on a real, applied result
      setDraftedDescriptions(descriptions); // retained for Reset to defaults
      const store = useWorkflowStore.getState();
      const current = store.assumptions;
      const next = { ...current };
      let changed = false;
      for (const [column, note] of Object.entries(descriptions)) {
        const key = fileId + ":" + column;
        const existing = current[key] || [];
        const documented = existing.some((a) => a && a.trim());
        if (!documented && note.trim()) {
          next[key] = [note];
          changed = true;
        }
      }
      if (changed) store.setAssumptions(next);
    };

    // After the welcome row is seeded server-side (by either the descriptions call
    // or the standalone domain-welcome call), it may not yet be in our in-memory
    // transcript — the boot fetch is cached and can predate it. Pull the transcript
    // and merge it directly (rather than invalidating useStageTranscript's query,
    // whose refetch races with the seed), then prime that query's cache so the two
    // stay consistent. The merge lands the welcome → the watcher releases the dots.
    const mergeWelcomeIntoTranscript = (showDots: boolean) => {
      if (showDots && !domainWelcomeAlreadyShown()) {
        awaitingWelcome.current = true;
        void fetchChatHistory(studySessionId)
          .then((msgs) => {
            if (cancelled) return;
            queryClient.setQueryData(queryKeys.chatHistory(studySessionId), msgs);
            useAssistantStore
              .getState()
              .mergeMessages(msgs, { markSeenDatasetId: datasetId });
          })
          .catch(() => {
            // Transcript unreachable — stop the dots rather than spin forever.
            releaseDomainThinking(datasetId);
            awaitingWelcome.current = false;
          });
      } else {
        releaseDomainThinking(datasetId);
      }
    };

    void getColumnDescriptions(datasetId)
      .then((cached) => {
        if (cancelled) return;
        if (cached) {
          // Cache hit — the draft is ready (possibly written by /explore). Pre-fill
          // instantly, but STILL seed the Domain welcome: on the very first /domain
          // visit for an /explore-seeded dataset this is a hit, so the descriptions
          // call (which normally seeds the greeting) never runs. The domain-welcome
          // endpoint is idempotent, so a genuine revisit is a no-op (welcomeCreated
          // false → no dots, no merge).
          applyDescriptions(cached.descriptions);
          const showDots = !domainWelcomeAlreadyShown();
          if (showDots) acquireDomainThinking(datasetId);
          void requestDomainWelcome({ datasetId, studySessionId })
            .then(({ welcomeCreated }) => {
              if (cancelled) return;
              mergeWelcomeIntoTranscript(showDots && welcomeCreated);
            })
            .catch(() => {
              // Welcome seeding is best-effort; never strand the dots.
              releaseDomainThinking(datasetId);
              awaitingWelcome.current = false;
            });
          return;
        }
        // Cache miss: today's full behavior (dots + welcome merge).
        // Show the chat thinking dots while the welcome is seeded + loaded — but only
        // when one isn't already on screen (skips a flash on a post-refresh visit whose
        // welcome was hydrated at boot). The dots are released on exactly one terminal
        // branch below (welcome landed / already existed / failure / unmount).
        const showDots = !domainWelcomeAlreadyShown();
        if (showDots) acquireDomainThinking(datasetId);
        setSeeding(true);
        return requestColumnDescriptions({ datasetId, studySessionId, stage: "domain" })
          .then(({ descriptions }) => {
            if (cancelled) return;
            applyDescriptions(descriptions);
            // The welcome row now exists server-side (this call seeds it, or it was
            // already there). Merge it into the in-memory transcript.
            mergeWelcomeIntoTranscript(showDots);
          })
          .catch(() => {
            // Drafting is a convenience; the user can still write notes by hand — but the
            // dots must stop (no welcome will land).
            releaseDomainThinking(datasetId);
            awaitingWelcome.current = false;
          })
          .finally(() => {
            if (!cancelled) setSeeding(false);
          });
      })
      .catch(() => {
        // Cache lookup unreachable — treat like a failed draft (no dots to release,
        // since we never acquired them before this point).
      });
    return () => {
      cancelled = true;
      // Navigate-away mid-seed / StrictMode unmount: never strand the dots.
      releaseDomainThinking(datasetId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId, studySessionId, fileId]);

  // Release the dots the instant the Domain welcome lands in the feed — the
  // subscription fires on the same store `set` that mergeMessages (in
  // useStageTranscript) appends it, so pendingCount drops to 0 in the same render
  // the bubble appears. No empty gap between dots and welcome. A stage-2 assistant
  // turn at this point is the welcome (no chat has happened yet on entry).
  useEffect(() => {
    if (!datasetId) return;
    const unsub = useAssistantStore.subscribe((state) => {
      if (!awaitingWelcome.current) return;
      const landed = state.messages.some((m) => m.who === "assistant" && m.stage === 2);
      if (landed) {
        releaseDomainThinking(datasetId);
        awaitingWelcome.current = false;
      }
    });
    return unsub;
  }, [datasetId, studySessionId]);

  return { proposal, persist, flush, seeding, draftedDescriptions };
}
