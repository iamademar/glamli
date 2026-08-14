/**
 * In-browser CSV parsing for the upload preview. The additive collection shows
 * the first few rows of the chosen spreadsheet *before* anything is uploaded, so
 * the parse has to happen client-side. This is a lightweight, delimiter-sniffing,
 * quote-aware parser — enough for a faithful preview, not a full CSV engine. The
 * authoritative row/column counts come from the WEKA profile after Continue; the
 * counts here are a client-side estimate for the pre-upload facts line.
 *
 * No HTML escaping here (the mockup's `esc()` is dropped): React escapes text
 * nodes, so cells render safely as `{value}` in JSX.
 */
import type { PreviewRow } from "@/api/types";

/** How many header + data rows to parse for the preview (1 header + 5 rows). */
const PREVIEW_LINES = 6;

/** Only read this many bytes for the preview so a 100 MB file never loads whole. */
const PREVIEW_BYTES = 256 * 1024;

export interface ParsedPreview {
  headers: string[];
  /** Up to 5 data rows, cells as strings (numbers are coerced later downstream). */
  rows: PreviewRow[];
  /**
   * Estimated data-row count. Accurate for files that fit within `PREVIEW_BYTES`;
   * for larger files it reflects only the prefix read, so treat as a lower bound
   * until the server profile lands.
   */
  rowCount: number;
  /** True when the count is from a truncated prefix read (an estimate). */
  rowCountApprox: boolean;
}

/** Pick the delimiter that splits the header line into the most fields. */
export function detectDelimiter(line: string): string {
  const counts = [",", ";", "\t", "|"].map((d) => [d, line.split(d).length] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 1 ? counts[0][0] : ",";
}

/** Split one CSV line into trimmed cells, honoring quotes and `""` escapes. */
export function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === delimiter && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse CSV text into a preview. `truncated` marks that `text` was a prefix read,
 * so `rowCount` is an estimate rather than an exact total.
 */
export function parseCsvClient(text: string, truncated = false): ParsedPreview {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.length);
  const delimiter = detectDelimiter(lines[0] || "");
  const rows = lines.slice(0, PREVIEW_LINES).map((l) => splitLine(l, delimiter));
  const headers = rows.shift() || [];
  return {
    headers,
    rows,
    rowCount: Math.max(0, lines.length - 1),
    rowCountApprox: truncated,
  };
}

/**
 * Read a prefix of the file and parse it into a preview. Reads only the first
 * `PREVIEW_BYTES` so a huge file never loads into memory just to show 7 rows;
 * the result is flagged approximate when the file is larger than the slice.
 */
export async function previewCsvFile(file: File): Promise<ParsedPreview> {
  const truncated = file.size > PREVIEW_BYTES;
  const slice = truncated ? file.slice(0, PREVIEW_BYTES) : file;
  const text = await slice.text();
  return parseCsvClient(text, truncated);
}
