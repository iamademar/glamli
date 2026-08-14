/**
 * Stage 1 — Upload, redesigned as an additive file collection. Files arrive in
 * any order (drop anywhere, choose a file, or choose a folder), accumulate, and
 * self-classify into the dataset to learn from, notes to read, or files we can't
 * use. Everything stays on the user's machine and is parsed/previewed in the
 * browser; nothing is uploaded until Continue.
 *
 * At Continue we ask the required familiarity question, then POST only the chosen
 * spreadsheet (with any notes file as metadata), record familiarity against the
 * real dataset id, fire the proactive EDA checklist, and advance to Domain. The
 * store ends with exactly one real ParsedFile — the single-dataset shape every
 * later stage expects.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { Icon } from "@/components/Icon";
import { Modal } from "@/components/Modal";
import { putDatasetFamiliarity, type OverallFamiliarity } from "@/api/datasetFamiliarity";
import { useMe } from "@/app/RequireAuth";
import { useSessionStore } from "@/store/sessionStore";
import { useStageTransition } from "@/features/workflow/useStageTransition";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useWekaWarmup } from "@/api/useWekaWarmup";
import type { MlExpertise } from "@/api/auth";

import { Ask } from "./Ask";
import { bytes, ext } from "./classifyFile";
import { DropVeil } from "./DropVeil";
import { FamiliarityStep } from "./FamiliarityStep";
import { FileSlot } from "./FileSlot";
import { HeldFilesList } from "./HeldFilesList";
import { previewCsvFile, type ParsedPreview } from "./parseCsvClient";
import { UploadDropzone } from "./UploadDropzone";
import { useFileDrop } from "./useFileDrop";
import { useToasts } from "./useToasts";
import { useUploadCollection, type HeldFile, type Role } from "./useUploadCollection";
import { maybeShowEdaChecklist, useUpload } from "./useUpload";

// Intro copy flexes by the user's self-reported ML expertise; only the framing
// changes, never the core promise (bring a spreadsheet, optionally notes).
const UPLOAD_INTRO: Record<MlExpertise, { title: string; lede: ReactNode }> = {
  beginner: {
    title: "Start with your data.",
    lede: (
      <>
        Upload your data folder. I&apos;ll look for your dataset (
        <code className="chip">.csv</code> or <code className="chip">.arff</code>) and any notes
        that explain what the columns mean. I&apos;ll use everything I find to help understand
        your data.
      </>
    ),
  },
  intermediate: {
    title: "Start with your dataset.",
    lede: (
      <>
        Upload your data folder. I&apos;ll look for your dataset (
        <code className="chip">.csv</code> or <code className="chip">.arff</code>) and any
        supporting files that describe the columns. I&apos;ll use them together to understand the
        dataset.
      </>
    ),
  },
  advanced: {
    title: "Start with your dataset.",
    lede: (
      <>
        Upload your data folder. I&apos;ll detect the dataset (
        <code className="chip">.csv</code> or <code className="chip">.arff</code>) and any
        accompanying metadata or column documentation, and use them together when analysing the
        data.
      </>
    ),
  },
};

// The noun each slot uses for the file filling it, flexed by the same expertise
// tier as UPLOAD_INTRO so a slot never contradicts the lede above it: the beginner
// lede promises "notes that explain what the columns mean", the advanced one leads
// with "metadata". The notes noun escalates notes → column documentation → metadata;
// bare nouns here, the "as your …" framing lives at the call site.
const ROLE_NOUN: Record<MlExpertise, { data: string; notes: string }> = {
  beginner: { data: "data", notes: "notes" },
  intermediate: { data: "dataset", notes: "column documentation" },
  advanced: { data: "dataset", notes: "metadata" },
};

const NOTE_PREVIEW_CHARS = 4000;

/** The project-scoped Explore route for a file (Stage 1's EDA report). */
function exploreRoute(projectId: string | undefined, fileName: string): string {
  return `/projects/${projectId}/upload/explore?file=${encodeURIComponent(fileName)}`;
}

export function UploadStage() {
  const goToStage = useStageTransition();
  const navigate = useNavigate();
  const { projectId } = useParams();
  const { track } = useTelemetry();
  const { files, runUpload } = useUpload();
  const me = useMe();
  const tier = me.data?.mlExpertise ?? "intermediate";
  const intro = UPLOAD_INTRO[tier];
  const roleNoun = ROLE_NOUN[tier];
  const studySessionId = useSessionStore((s) => s.studySessionId);
  useWekaWarmup();

  const collection = useUploadCollection();
  const { message: toastMessage, show: toastShow, toast } = useToasts();
  const { dragging } = useFileDrop((incoming) => addFiles(incoming));

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const notesInputRef = useRef<HTMLInputElement>(null);
  // Set only while a Replace picker is open (the key being swapped out); one per
  // role so a data replace and a notes replace never cross wires.
  const pendingSwapKey = useRef<string | null>(null);
  const pendingNotesSwapKey = useRef<string | null>(null);

  // Both slots are collapsed by default; the facts on the closed row are enough
  // to sanity-check the file without opening it.
  const [dataOpen, setDataOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  // Client-parsed preview of the chosen CSV + text of the primary note. Cached by
  // key so switching back and forth doesn't re-read. Kept out of the reducer —
  // these are async-derived, not part of the collection's identity.
  const [preview, setPreview] = useState<ParsedPreview | null>(null);
  const previewCache = useRef<Map<string, ParsedPreview>>(new Map());
  const [noteText, setNoteText] = useState<string | null>(null);
  const noteCache = useRef<Map<string, string>>(new Map());

  // A pre-existing dataset in the store (a return visit after Continue): the raw
  // Files are gone, but the uploaded dataset remains. Show it read-only rather
  // than an empty dropzone that looks like the upload was discarded.
  const existingReal = files.find((f) => f.datasetId && f.status === "parsed") ?? null;

  const { chosen, primaryNote } = collection;

  // Parse the chosen CSV for its preview when it changes. Guard against a stale
  // async result if the user switches the chosen file mid-read.
  useEffect(() => {
    if (!chosen || ext(chosen.file.name) !== "csv") {
      setPreview(null);
      return;
    }
    const key = chosen.key;
    const cached = previewCache.current.get(key);
    if (cached) {
      setPreview(cached);
      track("dataset.previewed", { fileName: chosen.file.name });
      return;
    }
    let cancelled = false;
    void previewCsvFile(chosen.file).then((parsed) => {
      previewCache.current.set(key, parsed);
      if (cancelled || collection.chosenKey !== key) return;
      setPreview(parsed);
      track("dataset.previewed", { fileName: chosen.file.name });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen?.key]);

  // Read the primary note's text (truncated) when it changes.
  useEffect(() => {
    if (!primaryNote) {
      setNoteText(null);
      return;
    }
    const key = primaryNote.key;
    const cached = noteCache.current.get(key);
    if (cached !== undefined) {
      setNoteText(cached);
      return;
    }
    setNoteText(null);
    let cancelled = false;
    void primaryNote.file.text().then((raw) => {
      const text = raw.slice(0, NOTE_PREVIEW_CHARS).trim();
      noteCache.current.set(key, text);
      if (!cancelled && collection.primaryNote?.key === key) setNoteText(text);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primaryNote?.key]);

  // --- adding files (from any source) + toasts ---
  function addFiles(incoming: File[], opts?: { replaceKey?: string; prefer?: Role }) {
    if (!incoming.length) return;
    const before = new Set(collection.held.map((h) => h.key));
    collection.add(incoming, opts);
    // Toast + note telemetry reflect what actually landed. Derive from the
    // incoming batch (dedupe against the prior set) since the reducer is async.
    const fresh = incoming.filter((f) => {
      const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      return !before.has([path, f.size, f.lastModified].join("|"));
    });
    const dupes = incoming.length - fresh.length;
    const noteAdded = fresh.find((f) => ["md", "txt", "names"].includes(ext(f.name)));
    if (noteAdded) track("dataset.metadata_attached", { fileName: noteAdded.name });
    if (opts?.replaceKey && fresh.length) toast(`Replaced with ${fresh[0].name}`);
    else if (fresh.length === 1) toast(`Added ${fresh[0].name}`);
    else if (fresh.length) toast(`Added ${fresh.length} files`);
    else if (dupes === 1) toast("That file is already here");
    else if (dupes) toast("Those files are already here");
  }

  const removeFile = (key: string) => {
    const gone = collection.held.find((h) => h.key === key);
    collection.remove(key);
    if (gone) toast(`Removed ${gone.file.name}`);
  };

  // Switch which file fills a role, from the held list. Data and notes each have
  // their own selection; the toast names the resulting file.
  const useFile = (key: string, role: Role) => {
    if (role === "data") collection.chooseData(key);
    else collection.chooseNote(key);
    const target = collection.held.find((h) => h.key === key);
    if (!target) return;
    toast(`Now using ${target.file.name} as your ${role === "data" ? roleNoun.data : roleNoun.notes}.`);
  };

  const declineNotes = () => {
    collection.declineNotes();
    toast("No problem, carrying on without notes");
  };

  // --- hidden pickers ---
  const browseFile = () => fileInputRef.current?.click();
  const browseFolder = () => {
    track("dataset.folder_browsed", {});
    folderInputRef.current?.click();
  };
  const browseNotes = () => notesInputRef.current?.click();
  const onFilesChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])];
    const swapKey = pendingSwapKey.current;
    pendingSwapKey.current = null;
    e.target.value = "";
    // Only swap if they actually picked a spreadsheet — choosing a README by
    // mistake must not delete the file they were replacing.
    const swapping = swapKey && picked.some((f) => ["csv", "arff"].includes(ext(f.name)));
    addFiles(picked, swapping ? { replaceKey: swapKey, prefer: "data" } : {});
  };
  const onNotesChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])];
    const swapKey = pendingNotesSwapKey.current;
    pendingNotesSwapKey.current = null;
    e.target.value = "";
    const swapping = swapKey && picked.some((f) => !["csv", "arff"].includes(ext(f.name)));
    addFiles(picked, swapping ? { replaceKey: swapKey, prefer: "note" } : {});
  };
  const onFolderChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])];
    e.target.value = "";
    addFiles(picked);
  };
  const onReplaceData = () => {
    if (!chosen) return;
    pendingSwapKey.current = chosen.key;
    browseFile();
  };
  const onReplaceNotes = () => {
    if (!primaryNote) return;
    pendingNotesSwapKey.current = primaryNote.key;
    browseNotes();
  };

  // --- Continue: familiarity → upload → familiarity persist → EDA → Domain ---
  const [askingFamiliarity, setAskingFamiliarity] = useState(false);
  const [pendingFamiliarity, setPendingFamiliarity] = useState<OverallFamiliarity | null>(null);
  const [pendingNote, setPendingNote] = useState("");
  const [continuing, setContinuing] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const beginContinue = () => {
    if (!collection.canContinue) return;
    setUploadError(null);
    setPendingFamiliarity(null);
    setPendingNote("");
    setAskingFamiliarity(true);
  };

  const submitContinue = async () => {
    const chosenFile = collection.chosen?.file;
    if (!chosenFile || !pendingFamiliarity) return;
    setContinuing(true);
    setUploadError(null);
    try {
      const noteFile = collection.primaryNote?.file ?? null;
      const finalised = await runUpload(chosenFile, noteFile);
      const familiarityNote = pendingNote.trim();
      // Only whether a note was written and how long it was — never the text.
      // It's free text about the participant's own dataset and could carry
      // identifying detail; ui_events is a high-volume interaction log. The text
      // itself lives in dataset_familiarity.familiarity_note, joinable for analysis.
      track("dataset.familiarity_recorded", {
        overall: pendingFamiliarity,
        hasNote: familiarityNote.length > 0,
        noteLength: familiarityNote.length,
      });
      if (finalised.datasetId && studySessionId) {
        try {
          await putDatasetFamiliarity(finalised.datasetId, {
            studySessionId,
            overallFamiliarity: pendingFamiliarity,
            familiarityNote: familiarityNote || undefined,
          });
        } catch (err) {
          // A familiarity write failure must not block navigation — the modal
          // already required an answer, so the client is the demo authority.
          console.warn("dataset-familiarity save failed", err);
        }
        maybeShowEdaChecklist(finalised.datasetId);
      }
      setAskingFamiliarity(false);
      // Land on the Explore report (still Stage 1) rather than jumping to Domain —
      // the user reviews the EDA there, then advances to Domain from that page. The
      // real stage transition to Domain fires from Explore's own Continue button.
      navigate(exploreRoute(projectId, finalised.name));
    } catch (err) {
      // Upload failed: nothing was persisted. Keep the collection, let them retry.
      setUploadError(err instanceof Error ? err.message : "Upload failed — try again.");
    } finally {
      setContinuing(false);
    }
  };

  // --- render ---
  const isCsv = chosen ? ext(chosen.file.name) === "csv" : false;
  const dataMeta = !chosen
    ? ""
    : isCsv && preview
      ? [
          `${preview.rowCountApprox ? "~" : ""}${preview.rowCount.toLocaleString("en-GB")} rows`,
          `${preview.headers.length} ${preview.headers.length === 1 ? "column" : "columns"}`,
          bytes(chosen.file.size),
        ].join(" · ")
      : `${bytes(chosen.file.size)} · ARFF, I will open it when you continue`;

  return (
    <div>
      <div className="stage-eyebrow">Stage 1 of 5</div>
      <h1 className="stage-title">{intro.title}</h1>
      <p className="stage-lede">{intro.lede}</p>

      {existingReal ? (
        <ExistingDatasetCard
          file={existingReal}
          onExplore={() => navigate(exploreRoute(projectId, existingReal.name))}
          onContinue={() => goToStage(2)}
          onStartOver={() => navigate("/dashboard")}
        />
      ) : !collection.hasAnything ? (
        <UploadDropzone onPickFile={browseFile} onPickFolder={browseFolder} />
      ) : (
        <section className="card upload-card" aria-live="polite">
          {/* Slot 1 — the dataset (or a prompt to add one). */}
          {chosen ? (
            <FileSlot
              roleLabel={`as your ${roleNoun.data}`}
              chipName={chosen.file.name}
              meta={dataMeta}
              open={dataOpen}
              onToggle={() => setDataOpen((v) => !v)}
              onReplace={onReplaceData}
              onRemove={() => removeFile(chosen.key)}
              bodyId="upload-data-body"
            >
              {isCsv && preview ? (
                <>
                  <div className="table-wrap" style={{ overflowX: "auto" }}>
                    <table className="preview">
                      <thead>
                        <tr>
                          {preview.headers.map((h, i) => (
                            <th key={i}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.rows.map((row, i) => (
                          <tr key={i}>
                            {preview.headers.map((_, j) => (
                              <td key={j}>{row[j] == null ? "" : row[j]}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="upload-body-note">
                    First {preview.rows.length} rows, exactly as they appear in your file.
                  </p>
                </>
              ) : (
                <p className="upload-body-note">Preview appears once I open the file.</p>
              )}
            </FileSlot>
          ) : (
            <Ask
              heading="Add the spreadsheet you want to learn from"
              body={
                primaryNote
                  ? "I have your notes ready to read alongside it."
                  : "Nothing here is a CSV or ARFF file yet."
              }
              actionLabel="Choose a folder"
              onAction={browseFolder}
              secondaryLabel="or choose a single file"
              onSecondary={browseFile}
            />
          )}

          {/* Slot 2 — the notes (or an offer to add them). */}
          {primaryNote ? (
            <FileSlot
              roleLabel={`as your ${roleNoun.notes}`}
              chipName={primaryNote.file.name}
              meta={`${bytes(primaryNote.file.size)} · explains what your columns mean`}
              open={notesOpen}
              onToggle={() => setNotesOpen((v) => !v)}
              onReplace={onReplaceNotes}
              onRemove={() => removeFile(primaryNote.key)}
              bodyId="upload-notes-body"
            >
              <div className="upload-notes-body">
                {noteText === null ? "Reading…" : noteText || "This file is empty."}
              </div>
            </FileSlot>
          ) : (
            chosen &&
            !collection.notesDeclined && (
              <Ask
                heading="Do you have a README or notes file?"
                body="Notes explain what your columns mean and where your dataset came from. They help me make better sense of it."
                actionLabel={`Add ${roleNoun.notes}`}
                onAction={browseNotes}
                secondaryLabel="I don't have one"
                onSecondary={declineNotes}
              />
            )
          )}

          <HeldFilesList
            held={collection.held}
            chosenKey={collection.chosenKey}
            notesKey={collection.notesKey}
            onAddFile={browseFile}
            onUse={useFile}
            onRemove={removeFile}
          />
        </section>
      )}

      {/* Hidden pickers: files, notes-only, and a directory picker for folders. */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".csv,.arff,.md,.txt,.names"
        style={{ display: "none" }}
        onChange={onFilesChosen}
      />
      <input
        ref={notesInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={onNotesChosen}
      />
      <input
        ref={folderInputRef}
        type="file"
        style={{ display: "none" }}
        onChange={onFolderChosen}
        {...{ webkitdirectory: "", directory: "" }}
      />

      {askingFamiliarity && (
        <Modal
          titleId="familiarity-modal-title"
          title={`Your familiarity with ${chosen?.file.name ?? "this file"}`}
          onClose={() => {}}
          dismissable={false}
          footer={
            <div className="modal-footer">
              {uploadError && <span className="upload-error">{uploadError}</span>}
              <button
                className="btn btn-primary"
                disabled={!pendingFamiliarity || continuing}
                onClick={() => void submitContinue()}
              >
                {continuing ? "Uploading…" : "Submit"}
              </button>
            </div>
          }
        >
          <div className="modal-body">
            <FamiliarityStep
              overallFamiliarity={pendingFamiliarity}
              onChangeOverall={setPendingFamiliarity}
              familiarityNote={pendingNote}
              onChangeNote={setPendingNote}
              fileName={chosen?.file.name}
            />
          </div>
        </Modal>
      )}

      {!existingReal && (
        <div className="actions upload-actions">
          <button
            className="btn btn-primary"
            disabled={!collection.canContinue || continuing}
            onClick={beginContinue}
          >
            Continue <Icon name="arrow-right" size={14} />
          </button>
        </div>
      )}

      <DropVeil show={dragging} />
      <div className={"upload-toast" + (toastShow ? " show" : "")}>{toastMessage}</div>
    </div>
  );
}

/** Read-only card shown on a return visit, when the dataset is already uploaded.
 *  Offers the same two forward moves a first-time user gets after Continue —
 *  re-open the Explore report, or advance to Domain — plus Start over. */
function ExistingDatasetCard({
  file,
  onExplore,
  onContinue,
  onStartOver,
}: {
  file: { name: string; rows: number; cols: number };
  onExplore: () => void;
  onContinue: () => void;
  onStartOver: () => void;
}) {
  return (
    <section className="card upload-card">
      <div className="upload-verdict">
        <div className="upload-verdict-row">
          <div className="upload-verdict-main">
            <p className="upload-verdict-line">
              I learned from <span className="chip">{file.name}</span>.
            </p>
            <div className="upload-facts">
              <span>{file.rows.toLocaleString("en-GB")} rows</span>
              <span className="dot">·</span>
              <span>{file.cols} columns</span>
            </div>
          </div>
          <div className="upload-verdict-actions">
            <button className="btn btn-sm btn-danger" onClick={onStartOver}>
              Start over
            </button>
            <button className="btn btn-sm" onClick={onExplore}>
              Explore your data <Icon name="arrow-right" size={13} />
            </button>
            <button className="btn btn-sm btn-primary" onClick={onContinue}>
              Continue to Domain <Icon name="arrow-right" size={13} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

// Re-export so tests and other modules keep a single import site if needed.
export type { HeldFile };
