/**
 * The "add row" plus the collapsible "N files available" inventory. The row
 * offers a quick "Add a file" and toggles the full list; the list shows every
 * held file (data → note → skip, biggest first) with its role icon, and lets the
 * user switch which data/note file is in use ("Use this one") or remove any file.
 * This is the only place the alternatives are named, so it is the only place the
 * choice lives.
 */
import { useState } from "react";

import { Icon } from "@/components/Icon";

import { FileIcon } from "./FileIcon";
import type { HeldFile, Role } from "./useUploadCollection";

interface Props {
  held: HeldFile[];
  chosenKey: string | null;
  notesKey: string | null;
  onAddFile: () => void;
  onUse: (key: string, role: Role) => void;
  onRemove: (key: string) => void;
}

const KIND_ORDER: Record<HeldFile["kind"], number> = { data: 0, note: 1, skip: 2 };

export function HeldFilesList({ held, chosenKey, notesKey, onAddFile, onUse, onRemove }: Props) {
  const [open, setOpen] = useState(false);

  const sorted = held
    .slice()
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.file.size - a.file.size);

  const n = held.length;

  return (
    <>
      <div className="upload-add-row">
        <span className="upload-add-copy">Anything else to add?</span>
        <button className="btn btn-sm" onClick={onAddFile}>
          Add a file
        </button>
        <span className="upload-add-spacer" />
        <button
          className="upload-held-toggle"
          aria-expanded={open}
          aria-controls="upload-held-list"
          onClick={() => setOpen((v) => !v)}
        >
          <span>
            {n} file{n === 1 ? "" : "s"} available
          </span>
          <span className={"chev" + (open ? " open" : "")} aria-hidden="true">
            <Icon name="chevron-down" size={12} />
          </span>
        </button>
      </div>
      {open && (
        <div id="upload-held-list" className="upload-held-list">
          {sorted.map((item) => {
            const inUse = item.key === chosenKey || item.key === notesKey;
            const path =
              (item.file as File & { webkitRelativePath?: string }).webkitRelativePath ||
              item.file.name;
            return (
              <div key={item.key} className={"upload-file-row" + (item.kind === "skip" ? " muted" : "")}>
                <span className="upload-file-glyph">
                  <FileIcon kind={item.kind} />
                </span>
                <span className="upload-file-name">{path}</span>
                {item.kind !== "skip" && !inUse && (
                  <button
                    className="btn-link"
                    onClick={() => onUse(item.key, item.kind as Role)}
                  >
                    Use this one
                  </button>
                )}
                <button
                  className="upload-file-remove"
                  aria-label={`Remove ${item.file.name}`}
                  onClick={() => onRemove(item.key)}
                >
                  <Icon name="x" size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
