/**
 * Upload orchestration, ported from app-core.jsx's multi-CSV handlers. Drives
 * the parse animation (rAF, 1600ms eased), the classify step (600ms then
 * join/concat/refused), and the merge-key / remove handlers — all against the
 * workflow store. The simulated timing is preserved; in slice 05 the parse +
 * classify steps are replaced by real backend calls. A parsed real upload ends
 * with the proactive EDA checklist card in the chat panel.
 */
import { useEffect } from "react";

import { profileToParsedFile, uploadDataset } from "@/api/datasets";
import { ApiError } from "@/api/client";
import { requestEdaChecklist } from "@/api/edaChecklists";
import type { MergeResult, ParsedFile } from "@/api/types";
import { emit } from "@/lib/telemetryClient";
import { nowTime } from "@/lib/time";
import {
  blankAssumptionsForFile,
  classify,
  makeFile,
  mergedSchema,
  migrateInitialAssumptions,
} from "@/mocks/schema";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

let realFileSeq = 0;
const nextRealFileId = (): string => `upload-${(realFileSeq += 1)}-${Date.now()}`;

// --- Chat "analyzing…" signifier ownership ---------------------------------
// A real upload shows the shared assistant thinking indicator from the moment it
// starts until GLAMLI has something to say (or the upload fails). That window
// spans three effects (upload → parse anim → classify → orientation), so each
// upload owns exactly one thinking increment keyed by its clientId. releaseThinking
// is idempotent — it decrements only if the id still holds an increment — so the
// far-apart terminal branches (network fail, refused, handoff, file removed) can
// each call it safely without risk of an unbalanced count.
const thinkingHolders = new Set<string>();
function acquireThinking(clientId: string): void {
  if (thinkingHolders.has(clientId)) return;
  thinkingHolders.add(clientId);
  useAssistantStore.getState().startThinking();
}
function releaseThinking(clientId: string): void {
  if (!thinkingHolders.delete(clientId)) return;
  useAssistantStore.getState().stopThinking();
}

// --- Proactive EDA checklist ------------------------------------------------
// Ask GLAMLI for the four-question EDA checklist card and append it to the chat
// (atomically — a structured card is not fake-streamed). Fires at most once per
// real datasetId; mock fixtures (no real datasetId) are skipped; failures never
// block the upload UX (the backend already falls back to a deterministic card
// on LLM failure, so a silent reject here means a network/WEKA failure). A
// *new* upload gets a new datasetId, so re-uploads get a fresh card.
//
// Called from UploadStage once the dataset-familiarity modal has been answered
// (not from the classify-completion timer below) — the checklist's generation
// prompt reads the dataset's recorded familiarity server-side, so firing it
// before an answer exists would generate against an unanswered/default value.
//
// Holds its own thinking increment across the round-trip (the upload's
// increment was already released at the classify handoff), released in BOTH the
// resolve and the silent reject so the indicator never spins forever.
export function maybeShowEdaChecklist(datasetId: string): void {
  const studySessionId = useSessionStore.getState().studySessionId;
  const store = useAssistantStore.getState();
  if (!studySessionId || store.hasSeenDataset(datasetId)) return;
  store.markDatasetSeen(datasetId); // mark BEFORE awaiting → fire-once even if the effect re-runs
  store.startThinking();
  void requestEdaChecklist({ datasetId, studySessionId, stage: "upload" })
    .then((res) => {
      const s = useAssistantStore.getState();
      s.stopThinking();
      // Injected under the persisted backend id so history rehydrate dedupes by id.
      s.pushAssistantCard({
        id: res.messageId,
        who: "assistant",
        text: `EDA checklist for \`${res.checklist.fileName}\``,
        t: nowTime(),
        stage: 1,
        card: res.checklist,
      });
      emit("eda_checklist.shown", { datasetId }, { stage: "upload", entityId: datasetId });
    })
    .catch(() => {
      // never block upload UX — silence is acceptable when the assistant is down,
      // but the indicator must still stop.
      useAssistantStore.getState().stopThinking();
    });
}

export function useUpload() {
  const files = useWorkflowStore((s) => s.files);
  const merges = useWorkflowStore((s) => s.merges);
  const setFiles = useWorkflowStore((s) => s.setFiles);
  const setMerges = useWorkflowStore((s) => s.setMerges);
  const setAssumptions = useWorkflowStore((s) => s.setAssumptions);
  const bumpMergeRevision = useWorkflowStore((s) => s.bumpMergeRevision);
  const targetCol = useWorkflowStore((s) => s.targetCol);
  const setTargetCol = useWorkflowStore((s) => s.setTargetCol);

  // --- Start a fixture upload (mock/dev path: appends a pending file) ---
  const startUpload = (fixtureName: string) => {
    const newFile = makeFile(fixtureName);
    newFile._pending = "parsing";
    newFile._progress = 0;
    setFiles([...useWorkflowStore.getState().files, newFile]);
    emit("file.upload_started", { fileName: newFile.name }, { stage: "upload", entityId: newFile.id });
  };

  // --- Run a REAL upload at Continue and return the finalised file. ---
  // In the additive-collection flow the CSV is already parsed + previewed
  // client-side, so there is no placeholder/parse-animation/classify step. This
  // POSTs the chosen data file (plus an optional notes file as metadata), writes
  // the ONE resulting ParsedFile into the store (the shape every downstream stage
  // reads via files.find(f => f.datasetId && status === "parsed")), and returns
  // it so the caller can sequence familiarity + the EDA checklist. Throws on
  // failure so the caller can surface it and let the user retry — nothing is
  // persisted on a failed attempt.
  //
  // The chat "analyzing…" indicator is acquired here for the network round-trip
  // and released when it settles (both success and failure). On success the
  // caller immediately calls maybeShowEdaChecklist, which re-acquires its own
  // increment for the checklist request, so the indicator continues without a
  // perceptible gap (both happen in the same turn).
  const runUpload = async (
    file: File,
    metadataFile?: File | null,
  ): Promise<ParsedFile> => {
    const studySessionId = useSessionStore.getState().studySessionId;
    if (!studySessionId) {
      throw new Error("No active study session — reload and try again.");
    }
    const clientId = nextRealFileId();
    emit("file.upload_started", { fileName: file.name }, { stage: "upload", entityId: clientId });
    acquireThinking(clientId);
    try {
      const profile = await uploadDataset(studySessionId, file, metadataFile);
      const finalised: ParsedFile = { ...profileToParsedFile(profile, clientId), status: "parsed" };
      // One real dataset per session: replace the store's files wholesale.
      setFiles([finalised]);
      emit(
        "file.upload_completed",
        { fileName: finalised.name, rows: finalised.rows, cols: finalised.cols },
        { stage: "upload", entityId: finalised.id },
      );
      emit("dataset.previewed", { fileName: finalised.name }, { stage: "upload", entityId: finalised.id });
      releaseThinking(clientId);
      return finalised;
    } catch (err) {
      releaseThinking(clientId);
      emit(
        "file.upload_rejected",
        { fileName: file.name },
        { stage: "upload", entityId: clientId },
      );
      throw err instanceof ApiError
        ? new Error(`Upload failed: ${err.message}`)
        : err instanceof Error
          ? err
          : new Error("Upload failed — check the connection and try again.");
    }
  };

  // --- Parse animation (rAF eased 0→100 over 1600ms) ---
  // Key the effect off the *id* of the parsing file, not the whole `files` array.
  // The rAF loop calls setFiles every frame; depending on `files` would tear the
  // effect down (cleanup cancels the rAF) and the guard would block re-scheduling,
  // freezing the animation after one frame — so _pending never reaches
  // "classifying", classify never runs, and the orientation never fires.
  const parsingId = files.find((f) => f._pending === "parsing")?.id ?? null;
  useEffect(() => {
    if (!parsingId) return;
    const targetId = parsingId;
    const DURATION = 1600;
    const start = performance.now();
    let raf = 0;
    let cancelled = false;
    const patch = (updater: (f: ParsedFile) => ParsedFile) =>
      setFiles(useWorkflowStore.getState().files.map((f) => (f.id === targetId ? updater(f) : f)));
    const tick = (now: number) => {
      if (cancelled) return;
      const t = Math.min(1, (now - start) / DURATION);
      const eased = 1 - Math.pow(1 - t, 3);
      const pct = Math.min(100, Math.round(eased * 100));
      patch((f) => ({ ...f, _progress: pct }));
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        setTimeout(() => {
          if (cancelled) return;
          patch((f) => ({ ...f, _pending: "classifying", _progress: 100 }));
        }, 220);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [parsingId, setFiles]);

  // --- Classify step (600ms → join/concat/refused) ---
  // Key off a stable trigger (the classifying file's id + whether it is ready),
  // NOT the whole `files`/`merges` arrays. Like the parse animation, this effect
  // calls setFiles; depending on the arrays would tear down the 600ms timer the
  // moment the profile patch lands. A real upload's columns arrive after the file
  // is already "classifying": when they do, `classifyReady` flips, the effect
  // re-arms, and the timer fires with columns present (→ maybeOrientDataset).
  const classifying = files.find((f) => f._pending === "classifying");
  const classifyReady = classifying
    ? `${classifying.id}:${classifying.columns.length > 0 || classifying.status === "refused"}`
    : null;
  useEffect(() => {
    if (!classifying || !classifyReady?.endsWith(":true")) return;
    const classifyingId = classifying.id;
    const timer = setTimeout(() => {
      const cur = useWorkflowStore.getState();
      const idx = cur.files.findIndex((f) => f.id === classifyingId);
      if (idx < 0) return;
      // Use the *current* store file (its columns/profile have landed by now),
      // not the value captured when the effect ran.
      const target = cur.files[idx];
      const isFirst = idx === 0;
      const prevSchema = mergedSchema(cur.files.slice(0, idx), cur.merges.slice(0, idx));
      const result: MergeResult | null = isFirst ? null : classify(prevSchema, target);
      const isRefused = !isFirst && result != null && result.kind === "refused";
      const finalised: ParsedFile = {
        ...target,
        _pending: undefined,
        _progress: undefined,
        status: isRefused ? "refused" : "parsed",
      };

      const nextFiles = cur.files.slice();
      nextFiles[idx] = finalised;
      setFiles(nextFiles);

      if (!isFirst && result) {
        const nextMerges = cur.merges.slice();
        nextMerges[idx - 1] = result;
        setMerges(nextMerges);
      }
      if (finalised.status === "parsed") {
        setAssumptions(
          isFirst
            ? migrateInitialAssumptions(finalised)
            : blankAssumptionsForFile(finalised, cur.assumptions),
        );
      }
      bumpMergeRevision();

      // Telemetry: the upload finished (parsed or refused); a parsed file is
      // previewable.
      emit(
        finalised.status === "refused" ? "file.upload_rejected" : "file.upload_completed",
        { fileName: finalised.name, rows: finalised.rows, cols: finalised.cols, mergeKind: result?.kind ?? "first" },
        { stage: "upload", entityId: finalised.id },
      );
      // Release the upload's thinking increment now that parsing is done.
      // UploadStage picks its own increment back up when it fires
      // maybeShowEdaChecklist, once the dataset-familiarity modal is answered.
      releaseThinking(classifyingId);
      if (finalised.status === "parsed") {
        emit("dataset.previewed", { fileName: finalised.name }, { stage: "upload", entityId: finalised.id });
      }
    }, 600);
    return () => clearTimeout(timer);
    // `classifyReady` encodes the file id + readiness; the timer reads merges/files
    // fresh from the store, so the array deps that froze this effect are gone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classifyReady, setFiles, setMerges, setAssumptions, bumpMergeRevision]);

  // --- Change a join's keys ---
  const onChangeMergeKeys = (idx: number, newKeys: [string, string][]) => {
    const cur = useWorkflowStore.getState();
    const next = cur.merges.slice();
    const existing = next[idx];
    if (!existing) return;
    const leftFile = cur.files[idx];
    const rightFile = cur.files[idx + 1];
    const overlap =
      leftFile && rightFile
        ? Math.round(
            (Math.min(leftFile.rows, rightFile.rows) / Math.max(leftFile.rows, rightFile.rows)) *
              100,
          )
        : existing.stats.overlap;
    next[idx] = { ...existing, keys: newKeys, stats: { ...existing.stats, overlap } };
    setMerges(next);
    bumpMergeRevision();
  };

  // --- Remove a file (and its merge + assumptions) ---
  const onRemoveFile = (fileId: string) => {
    const cur = useWorkflowStore.getState();
    const idx = cur.files.findIndex((f) => f.id === fileId);
    if (idx < 0) return;
    // If the file was removed mid-parse/mid-classify it may still hold the
    // thinking increment — release it so the indicator can't strand on.
    releaseThinking(fileId);
    setFiles(cur.files.filter((_, i) => i !== idx));
    setMerges(idx <= 0 ? cur.merges.slice(1) : cur.merges.filter((_, i) => i !== idx - 1));
    const nextAssumptions = { ...cur.assumptions };
    Object.keys(nextAssumptions).forEach((k) => {
      if (k.startsWith(fileId + ":")) delete nextAssumptions[k];
    });
    setAssumptions(nextAssumptions);
    if (targetCol && targetCol.startsWith(fileId + ":")) setTargetCol(null);
    bumpMergeRevision();
  };

  return { files, merges, startUpload, runUpload, setFiles, onChangeMergeKeys, onRemoveFile };
}
