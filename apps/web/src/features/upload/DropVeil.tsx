/**
 * Full-page overlay shown while a file is being dragged over the window, so it is
 * obvious a drop anywhere will be accepted.
 */
interface Props {
  show: boolean;
}

export function DropVeil({ show }: Props) {
  return (
    <div className={"upload-drop-veil" + (show ? " show" : "")} aria-hidden="true">
      <div className="upload-drop-veil-inner">Add these to your dataset</div>
    </div>
  );
}
