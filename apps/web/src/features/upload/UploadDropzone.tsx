/**
 * The empty-state dropzone shown before any file is held. A primary "Choose a
 * folder" — it picks up the dataset and any notes beside it in one go — and a
 * quieter "or choose a single file" link; the whole page also accepts drops
 * (see useFileDrop), so this is one of several ways in.
 */
import { Icon } from "@/components/Icon";

interface Props {
  onPickFile: () => void;
  onPickFolder: () => void;
}

export function UploadDropzone({ onPickFile, onPickFolder }: Props) {
  return (
    <div className="dropzone" onClick={onPickFolder}>
      <div>
        <div className="upload-dropzone-icon" aria-hidden="true">
          <Icon name="arrow-up" size={22} />
        </div>
        <h2 className="upload-dropzone-title">Drop your file or folder here</h2>
        <p className="muted">CSV or ARFF, up to 100&nbsp;MB</p>
        <div className="upload-drop-actions">
          <button
            className="btn btn-primary"
            onClick={(e) => {
              e.stopPropagation();
              onPickFolder();
            }}
          >
            Choose a folder
          </button>
          <button
            className="btn-link"
            onClick={(e) => {
              e.stopPropagation();
              onPickFile();
            }}
          >
            or choose a single file
          </button>
        </div>
      </div>
    </div>
  );
}
