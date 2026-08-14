/**
 * The EDA checklist card — the assistant's post-upload message. Four questions,
 * each with a live status icon (✓ done / ! needs attention / ○ not started),
 * grounded fact lines, and a link into the matching Explore surface.
 *
 * The ✓ ticks are NOT part of the persisted message: done-state is read live from
 * the checklist store at render time, so every copy of the card (the original and
 * any buried-card re-sends) always shows current progress. The "!"/"○" initial
 * state comes from the card payload's `attention` flag.
 */
import type { ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";

import type { EdaChecklist, EdaChecklistItem } from "@/api/edaChecklists";
import { emit } from "@/lib/telemetryClient";
import { useEdaChecklistStore } from "@/store/edaChecklistStore";

import { Markdown } from "./Markdown";

/** The Explore tab each link target opens — link values ARE tab ids. */
function exploreSearch(item: EdaChecklistItem, fileName: string): string {
  const params = new URLSearchParams({ file: fileName });
  params.set("tab", item.link);
  return params.toString();
}

const LINK_LABEL: Record<EdaChecklistItem["key"], string> = {
  contents: "Review dataset overview",
  trust: "Review data quality",
  fields: "Explore columns",
  relationships: "Explore relationships",
};

function StatusIcon({ status }: { status: "done" | "attention" | "not_started" }) {
  if (status === "done") {
    return (
      <span className="eda-status done" aria-label="Reviewed">
        ✓
      </span>
    );
  }
  if (status === "attention") {
    return (
      <span className="eda-status attention" aria-label="Needs your attention">
        !
      </span>
    );
  }
  return (
    <span className="eda-status todo" aria-label="Not started">
      ○
    </span>
  );
}

/**
 * Render an item's fact lines. A fact ending in `:` is a lead-in header (plain,
 * no bullet) that opens a bulleted list; every fragment line after it becomes a
 * bullet, until the next header. A fact with no preceding header (Q3/Q4's single
 * sentence) stays a plain line. This keeps the "You can answer by checking
 * whether: • … • …" shape without the fact list carrying structure — the
 * trailing colon is the only signal.
 */
function renderFacts(facts: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let bullets: string[] = [];
  let bulleting = false; // true once a header has opened a list

  const flushBullets = () => {
    if (bullets.length === 0) return;
    const items = bullets;
    out.push(
      <ul key={`ul-${out.length}`} className="eda-fact-list">
        {items.map((fact, j) => (
          <li key={j}>
            <Markdown text={fact} />
          </li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  for (const fact of facts) {
    if (fact.trimEnd().endsWith(":")) {
      // Header: close any open list, emit the lead-in, and open a new list.
      flushBullets();
      out.push(
        <div key={`lead-${out.length}`} className="eda-fact eda-fact-lead">
          <Markdown text={fact} />
        </div>,
      );
      bulleting = true;
    } else if (bulleting) {
      bullets.push(fact); // a check line under an open header
    } else {
      // Standalone fact with no preceding header → plain line (Q3/Q4).
      out.push(
        <div key={`fact-${out.length}`} className="eda-fact">
          <Markdown text={fact} />
        </div>,
      );
    }
  }
  flushBullets();
  return out;
}

export function EdaChecklistCard({ card }: { card: EdaChecklist }) {
  const navigate = useNavigate();
  const { projectId } = useParams();
  const done = useEdaChecklistStore((s) => s.progress[card.datasetId]);

  const statusFor = (item: EdaChecklistItem) =>
    done?.[item.key] ? "done" : item.attention ? "attention" : "not_started";

  const open = (item: EdaChecklistItem) => {
    emit(
      "eda_checklist.item_opened",
      { item: item.key, datasetId: card.datasetId },
      { stage: "upload", entityId: card.datasetId },
    );
    navigate(`/projects/${projectId}/upload/explore?${exploreSearch(item, card.fileName)}`);
  };

  return (
    <div className="eda-card">
      <div className="eda-intro">
        <Markdown text={card.intro} />
      </div>
      <ol className="eda-items">
        {card.items.map((item, i) => (
          <li key={item.key} className="eda-item">
            <div className="eda-item-head">
              <StatusIcon status={statusFor(item)} />
              <span className="eda-question">
                {i + 1}. {item.question}
              </span>
            </div>
            {item.facts.length > 0 && (
              <div className="eda-facts">{renderFacts(item.facts)}</div>
            )}
            <button className="btn btn-sm eda-link" onClick={() => open(item)}>
              {LINK_LABEL[item.key]} →
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
