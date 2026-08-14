/**
 * The user's self-reported overall dataset familiarity — a deliberately
 * simplified re-entry of the withdrawn master §5.8 `domain_familiarity`
 * concept: a static self-report the user fills in directly, not an
 * LLM-inferred assessment. Per-column review was dropped (too much friction
 * for one question); this is the overall question only.
 */
import type { OverallFamiliarity } from "@/api/datasetFamiliarity";

const OVERALL_OPTIONS: { value: OverallFamiliarity; label: string }[] = [
  { value: "unfamiliar", label: "I’m not familiar with this dataset" },
  { value: "somewhat_familiar", label: "I know some, but want help with unclear terms" },
  { value: "familiar", label: "I understand most of the columns" },
];

export interface FamiliarityStepProps {
  overallFamiliarity: OverallFamiliarity | null;
  onChangeOverall: (value: OverallFamiliarity) => void;
  /** Free-text note refining the coarse level; "" when unanswered (it's optional). */
  familiarityNote: string;
  onChangeNote: (value: string) => void;
  /** Names the file in the question; falls back to "this file" when a caller omits it. */
  fileName?: string;
}

/** Matches the backend's `max_length=500` on `familiarityNote` — a 501st character
 *  would 422, so stop the typing rather than fail the save. */
const NOTE_MAX_CHARS = 500;

export function FamiliarityStep({
  overallFamiliarity,
  onChangeOverall,
  familiarityNote,
  onChangeNote,
  fileName,
}: FamiliarityStepProps) {
  return (
    <>
      <fieldset style={{ border: "none", padding: 0 }}>
        <legend className="small muted" style={{ padding: 0, marginBottom: 8 }}>
          How familiar are you with the terms in {fileName ?? "this file"} ?
        </legend>
        {OVERALL_OPTIONS.map((opt) => (
          <label
            key={opt.value}
            className="small"
            style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}
          >
            <input
              type="radio"
              name="overall-familiarity"
              value={opt.value}
              checked={overallFamiliarity === opt.value}
              onChange={() => onChangeOverall(opt.value)}
            />
            {opt.label}
          </label>
        ))}
      </fieldset>

      {/* Optional free text, mirroring the ML-background note on the anonymous
          welcome screen. The radio gives a coarse level; this lets the user say
          what specifically they do or don't know about THIS dataset. Both feed
          the agents' explanation tone. Never required — Submit stays enabled on
          the radio alone. */}
      <div style={{ marginTop: 14 }}>
        <label htmlFor="familiarity-note" className="dom-detail-fieldlabel">
          Anything you’d like to add about this dataset? (optional)
        </label>
        <textarea
          id="familiarity-note"
          className="dom-detail-description"
          value={familiarityNote}
          onChange={(e) => onChangeNote(e.target.value)}
          placeholder="e.g. I know the customer columns, but not what churn_flag means"
          maxLength={NOTE_MAX_CHARS}
          rows={3}
          // .dom-detail-description is `resize:none; overflow:hidden` for the
          // Domain modal's JS auto-grow; this box is a plain fixed-row field.
          style={{ resize: "vertical", overflow: "auto" }}
        />
      </div>
    </>
  );
}
