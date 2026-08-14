/**
 * Tile modal (rows / columns / missing / outliers / duplicates) — ported from
 * the prototype's TileModal. Renders the computed tile dialog (eyebrow, title,
 * paragraphs), a chat-pill row, and an optional footer.
 */
import { ChatPills } from "./ChatPills";
import { ExploreModal } from "./ExploreModal";
import type { TileDialog } from "./explore-stats";

interface TileModalProps {
  tile: TileDialog;
  /** LLM-generated follow-up questions for this tile (empty if none). */
  questions: string[] | undefined;
  onClose: () => void;
}

export function TileModal({ tile, questions, onClose }: TileModalProps) {
  return (
    <ExploreModal onClose={onClose} ariaLabel={tile.title}>
      <div className="xp-modal-eyebrow mono">{tile.eyebrow}</div>
      <h2 className="xp-modal-title">{tile.title}</h2>
      <div className="xp-modal-body">
        {tile.paragraphs.map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </div>
      <ChatPills questions={questions} onClose={onClose} />
      {tile.footer && <div className="xp-modal-footer">{tile.footer}</div>}
    </ExploreModal>
  );
}
