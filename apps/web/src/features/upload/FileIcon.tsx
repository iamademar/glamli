/**
 * Small document icons for the held-files list, following the convention people
 * know from spreadsheets vs docs: a green page with a table for the dataset, a
 * cool-toned page with lines of text for the notes, and a faint struck-through
 * page for files we cannot use. Colours are driven by CSS custom properties so
 * the icons stay legible in light and dark themes.
 */
import type { FileKind } from "./classifyFile";

const TONE: Record<FileKind, { line: string; fill: string }> = {
  data: { line: "var(--accent-ink)", fill: "var(--accent-soft)" },
  note: { line: "var(--upload-note-ink)", fill: "var(--upload-note-soft)" },
  skip: { line: "var(--text-3)", fill: "var(--surface-2)" },
};

export function FileIcon({ kind }: { kind: FileKind }) {
  const tone = TONE[kind];
  return (
    <svg viewBox="0 0 22 26" width="24" height="24" aria-hidden="true">
      <path
        d="M6 2.5h6.5L17.5 7.5v14a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5v-18A1.5 1.5 0 0 1 6 2.5Z"
        fill={tone.fill}
        stroke={tone.line}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M12.5 2.5V6a1.5 1.5 0 0 0 1.5 1.5h3.5"
        fill="none"
        stroke={tone.line}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {kind === "data" ? (
        <>
          <rect x="6.9" y="10.6" width="8.2" height="7.8" rx="1" fill="none" stroke={tone.line} strokeWidth="1.1" />
          <path d="M6.9 13.2h8.2M11 10.6v7.8" stroke={tone.line} strokeWidth="1.1" />
        </>
      ) : kind === "note" ? (
        <path
          d="M7.2 11.4h7.6M7.2 14.4h7.6M7.2 17.4h4.8"
          stroke={tone.line}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      ) : (
        <path d="M7.4 18.6 15 11" stroke={tone.line} strokeWidth="1.2" strokeLinecap="round" />
      )}
    </svg>
  );
}
