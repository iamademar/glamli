/**
 * The additive upload collection's state machine. Files arrive in any order (drop
 * or pick), accumulate, and self-classify into data / note / skip. One data file
 * is "chosen" to learn from and one note file is "chosen" as metadata; either can
 * be switched from the held list. Nothing here uploads — this is pure client-side
 * state the orchestrator reads to render the slots, drained into a single upload
 * at Continue.
 *
 * State lives in a reducer so the accumulate / replace / auto-pick rules are
 * explicit and testable. Raw File objects never enter the persisted workflow
 * store (they are not serializable); this collection is component-scoped.
 */
import { useCallback, useMemo, useReducer } from "react";

import { classify, type FileKind } from "./classifyFile";

export interface HeldFile {
  /** Stable identity: relative-path|size|lastModified, for dedupe + React keys. */
  key: string;
  file: File;
  kind: FileKind;
  why: string;
}

/** Which role a pick/replace targets. */
export type Role = "data" | "note";

interface State {
  held: HeldFile[];
  chosenKey: string | null;
  notesKey: string | null;
  /** The user said they have no notes file — hide the ask for the session. */
  notesDeclined: boolean;
}

interface AddOptions {
  /** Remove this key as part of the add (a Replace). */
  replaceKey?: string;
  /** Force the just-added file of this role to become the chosen one for it. */
  prefer?: Role;
}

type Action =
  | { type: "ADD"; files: File[]; opts: AddOptions }
  | { type: "REMOVE"; key: string }
  | { type: "CHOOSE"; role: Role; key: string }
  | { type: "DECLINE_NOTES" }
  | { type: "CLEAR" };

/** Stable dedupe key for a File. lastModified may be 0 in some sources — acceptable. */
export function keyOf(file: File): string {
  const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
  return [path, file.size, file.lastModified].join("|");
}

const filterKind = (held: HeldFile[], kind: FileKind) => held.filter((h) => h.kind === kind);

/** The biggest held file of a kind, or null — the auto-pick heuristic. */
function biggest(held: HeldFile[], kind: FileKind): HeldFile | null {
  return filterKind(held, kind)
    .slice()
    .sort((a, b) => b.file.size - a.file.size)[0] ?? null;
}

/**
 * Fill each role's selection with the biggest candidate, but only when that role
 * is currently empty or its key no longer exists. An explicit user choice is
 * never overruled by a later drop.
 */
function ensureSelections(state: State): State {
  let { chosenKey, notesKey } = state;
  if (!chosenKey || !state.held.some((h) => h.key === chosenKey)) {
    chosenKey = biggest(state.held, "data")?.key ?? null;
  }
  if (!notesKey || !state.held.some((h) => h.key === notesKey)) {
    notesKey = biggest(state.held, "note")?.key ?? null;
  }
  return { ...state, chosenKey, notesKey };
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "ADD": {
      let held = state.held.slice();
      const freshKeys: string[] = [];
      for (const file of action.files) {
        const key = keyOf(file);
        if (held.some((h) => h.key === key)) continue; // dedupe
        held.push({ key, file, ...classify(file) });
        freshKeys.push(key);
      }

      let chosenKey = state.chosenKey;
      let notesKey = state.notesKey;
      if (action.opts.replaceKey) {
        held = held.filter((h) => h.key !== action.opts.replaceKey);
        if (chosenKey === action.opts.replaceKey) chosenKey = null;
        if (notesKey === action.opts.replaceKey) notesKey = null;
      }

      // A replacement lands on the file just picked for that role, not on
      // whichever happens to be biggest.
      if (action.opts.prefer) {
        const pick = held.find((h) => h.kind === action.opts.prefer && freshKeys.includes(h.key));
        if (pick) {
          if (action.opts.prefer === "data") chosenKey = pick.key;
          else notesKey = pick.key;
        }
      }

      return ensureSelections({ ...state, held, chosenKey, notesKey });
    }

    case "REMOVE": {
      const held = state.held.filter((h) => h.key !== action.key);
      const chosenKey = state.chosenKey === action.key ? null : state.chosenKey;
      const notesKey = state.notesKey === action.key ? null : state.notesKey;
      return ensureSelections({ ...state, held, chosenKey, notesKey });
    }

    case "CHOOSE": {
      const target = state.held.find((h) => h.key === action.key);
      if (!target || target.kind !== action.role) return state;
      return action.role === "data"
        ? { ...state, chosenKey: action.key }
        : { ...state, notesKey: action.key };
    }

    case "DECLINE_NOTES":
      return { ...state, notesDeclined: true };

    case "CLEAR":
      return { held: [], chosenKey: null, notesKey: null, notesDeclined: false };

    default:
      return state;
  }
}

export interface UploadCollection {
  held: HeldFile[];
  chosenKey: string | null;
  notesKey: string | null;
  notesDeclined: boolean;
  dataFiles: HeldFile[];
  noteFiles: HeldFile[];
  skipFiles: HeldFile[];
  chosen: HeldFile | null;
  /** The note file chosen as metadata (tracked, not just noteFiles[0]). */
  primaryNote: HeldFile | null;
  hasAnything: boolean;
  /** Continue is allowed once a data file is chosen. */
  canContinue: boolean;
  add: (files: File[], opts?: AddOptions) => void;
  remove: (key: string) => void;
  chooseData: (key: string) => void;
  chooseNote: (key: string) => void;
  declineNotes: () => void;
  clear: () => void;
}

export function useUploadCollection(): UploadCollection {
  const [state, dispatch] = useReducer(reduce, {
    held: [],
    chosenKey: null,
    notesKey: null,
    notesDeclined: false,
  });

  const add = useCallback((files: File[], opts: AddOptions = {}) => {
    if (files.length) dispatch({ type: "ADD", files, opts });
  }, []);
  const remove = useCallback((key: string) => dispatch({ type: "REMOVE", key }), []);
  const chooseData = useCallback((key: string) => dispatch({ type: "CHOOSE", role: "data", key }), []);
  const chooseNote = useCallback((key: string) => dispatch({ type: "CHOOSE", role: "note", key }), []);
  const declineNotes = useCallback(() => dispatch({ type: "DECLINE_NOTES" }), []);
  const clear = useCallback(() => dispatch({ type: "CLEAR" }), []);

  return useMemo<UploadCollection>(() => {
    const dataFiles = filterKind(state.held, "data");
    const noteFiles = filterKind(state.held, "note");
    const skipFiles = filterKind(state.held, "skip");
    const chosen = state.held.find((h) => h.key === state.chosenKey) ?? null;
    const primaryNote = state.held.find((h) => h.key === state.notesKey) ?? null;
    return {
      held: state.held,
      chosenKey: state.chosenKey,
      notesKey: state.notesKey,
      notesDeclined: state.notesDeclined,
      dataFiles,
      noteFiles,
      skipFiles,
      chosen,
      primaryNote,
      hasAnything: state.held.length > 0,
      canContinue: chosen !== null,
      add,
      remove,
      chooseData,
      chooseNote,
      declineNotes,
      clear,
    };
  }, [state, add, remove, chooseData, chooseNote, declineNotes, clear]);
}
