/**
 * File classification for the additive upload collection. Every file the user
 * drops or picks is sorted into one of three kinds so the UI can react without
 * uploading anything: a dataset to learn from, notes to read for column
 * descriptions, or something we cannot use.
 *
 * Pure and side-effect-free so it is trivially unit-testable and safe to call
 * on every incoming file.
 */

/** Dataset file extensions (mirror of the API's `_ALLOWED_EXTS`). */
export const DATA_EXT = ["csv", "arff"] as const;

/**
 * Notes / data-dictionary extensions accepted as prompt context. `.names`
 * (UCI-style attribute descriptions) is accepted alongside plain text; the
 * backend metadata allowlist accepts the same set.
 */
export const NOTE_EXT = ["md", "txt", "names"] as const;

export type FileKind = "data" | "note" | "skip";

export interface Classification {
  kind: FileKind;
  /** Short human explanation shown in the held-files list. */
  why: string;
}

/** The lowercased extension of a filename, or "" when there is none. */
export function ext(name: string): string {
  const parts = name.toLowerCase().split(".");
  return parts.length > 1 ? (parts.pop() as string) : "";
}

/** A compact human-readable byte size (B / KB / MB). */
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// A bare README / notes file with no (or an unusual) extension is common in
// downloaded datasets — treat well-known documentation names as notes.
const NOTE_BASENAME = /^(readme|notes|description|dictionary|about)/;

/** Sort a file into data / note / skip with a reason for the held list. */
export function classify(file: File): Classification {
  const e = ext(file.name);
  if ((DATA_EXT as readonly string[]).includes(e)) {
    return { kind: "data", why: `${e.toUpperCase()} spreadsheet` };
  }
  if ((NOTE_EXT as readonly string[]).includes(e)) {
    return { kind: "note", why: "Notes about the columns" };
  }
  if (NOTE_BASENAME.test(file.name.toLowerCase())) {
    return { kind: "note", why: "Notes about the columns" };
  }
  if (file.name.startsWith(".")) {
    return { kind: "skip", why: "Hidden system file" };
  }
  return { kind: "skip", why: `I cannot read ${e ? "." + e : "this"} files` };
}
