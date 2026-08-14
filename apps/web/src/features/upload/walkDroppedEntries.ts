/**
 * Turn a folder drop into a flat list of Files. A plain `dataTransfer.files`
 * hands back a zero-byte directory stub when a folder is dropped, so folders are
 * read via the (Chromium/WebKit) entries API instead: each dropped item is
 * resolved to a FileSystemEntry and walked recursively, depth-capped to avoid a
 * pathological deep tree. Browsers without the entries API (Firefox) fall back to
 * the flat file list at the call site.
 */

const MAX_DEPTH = 4;

/** Recursively collect Files under one entry into `out` (depth-capped). */
async function walk(entry: FileSystemEntry, out: File[], depth = 0): Promise<void> {
  if (depth > MAX_DEPTH) return;
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File | null>((resolve) =>
      fileEntry.file(resolve, () => resolve(null)),
    );
    if (file) out.push(file);
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries yields the directory in batches; keep reading until empty.
  let batch: FileSystemEntry[];
  do {
    batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([])),
    );
    for (const child of batch) await walk(child, out, depth + 1);
  } while (batch.length);
}

/**
 * Resolve a drop's DataTransferItemList into a flat File list, walking any
 * folders. Returns [] when the entries API is unavailable so the caller can fall
 * back to `dataTransfer.files`.
 */
export async function readDroppedItems(items: DataTransferItemList): Promise<File[]> {
  const entries = [...items]
    .map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => Boolean(e));

  const out: File[] = [];
  for (const entry of entries) await walk(entry, out);
  return out;
}
