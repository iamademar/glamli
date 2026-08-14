/**
 * Page-wide drag-and-drop for the upload stage. Files can be dropped anywhere on
 * the page (not just on the dropzone), so this hangs window-level listeners and
 * tracks a drag-depth counter to keep the full-page veil stable across the
 * dragenter/dragleave storm that nested elements produce. Dropped folders are
 * walked via the entries API, falling back to the flat file list when it is
 * unavailable.
 */
import { useEffect, useRef, useState } from "react";

import { readDroppedItems } from "./walkDroppedEntries";

/** True only when the drag payload actually carries files (not text/links). */
function hasFiles(e: DragEvent): boolean {
  return [...(e.dataTransfer?.types || [])].includes("Files");
}

export function useFileDrop(onFiles: (files: File[]) => void): { dragging: boolean } {
  const [dragging, setDragging] = useState(false);
  // Keep the latest callback without re-binding listeners every render.
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;

  useEffect(() => {
    let depth = 0;

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onLeave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (!e.dataTransfer) return;
      // Capture before the async walk — dataTransfer is neutered after the event.
      const items = e.dataTransfer.items;
      const flat = [...e.dataTransfer.files];
      // Folders need the entries API; fall back to the flat list otherwise.
      void readDroppedItems(items).then((walked) => {
        const files = walked.length ? walked : flat;
        if (files.length) onFilesRef.current(files);
      });
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return { dragging };
}
