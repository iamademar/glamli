/**
 * Stage 3 — per-feature explainer modal, ported from stages.jsx
 * FeatureExplainerModal + deriveFeatureTreatment + sampleColumnValues.
 *
 * Opened by clicking an input node. Derives the ML treatment from the column's
 * type / id-shape / join-key role and renders feature-specific copy: detected
 * type → treatment → an example of what the model sees → why this avoids a
 * mistake. Real example values are sampled from the column's source fixture when
 * available, so the copy is grounded in the uploaded data.
 */
import { type ReactNode } from "react";

import type { FeatureExplanation } from "@/api/featureExplanations";
import { Modal, ModalSuggest } from "@/components/Modal";
import { Markdown } from "@/features/assistant/Markdown";
import { renderInlineCode } from "@/lib/columns";
import { FILE_FIXTURES } from "@/mocks/fixtures";
import { generateFullRows } from "@/mocks/preview";

import type { SetupColumn } from "./columns";

type TreatmentKind = "id" | "joinkey" | "numeric" | "categorical" | "boolean" | "target";

interface FeatureTreatment {
  type: string;
  treatment: string;
  kind: TreatmentKind;
}

/** Pull a few real sample values for a column from its source fixture. */
function sampleColumnValues(fileName: string | null, colName: string, n: number): string[] {
  try {
    if (!fileName) return [];
    const fx = Object.values(FILE_FIXTURES).find((f) => f.name === fileName);
    if (!fx) return [];
    const idx = fx.columns.findIndex((c) => c.name === colName);
    if (idx < 0) return [];
    const rows = generateFullRows(fileName) || [];
    const seen: string[] = [];
    for (const r of rows) {
      const v = r[idx];
      if (v === "" || v == null) continue;
      const s = String(v);
      if (!seen.includes(s)) seen.push(s);
      if (seen.length >= (n || 3)) break;
    }
    return seen;
  } catch {
    return [];
  }
}

/** Map a column to { type, treatment, kind } using the same rules the
 * Technical view / setup diagram already imply. */
function deriveFeatureTreatment(
  col: SetupColumn,
  colIndex: number,
  isTarget: boolean,
): FeatureTreatment {
  const looksId = (colIndex === 0 && /(^|_)id$/i.test(col.name)) || /(^|_)id$/i.test(col.name);
  if (isTarget)
    return {
      type: col.type === "boolean" ? "binary" : col.type,
      treatment: "Target candidate",
      kind: "target",
    };
  if (col.isJoinKey) return { type: "ID / key", treatment: "Used to join files (not an input column)", kind: "joinkey" };
  if (looksId) return { type: "ID / string", treatment: "Dropped, not predictive", kind: "id" };
  if (col.type === "numeric") return { type: "numeric", treatment: "Used as numeric input column", kind: "numeric" };
  if (col.type === "boolean") return { type: "binary", treatment: "Used as input column", kind: "boolean" };
  return { type: "categorical", treatment: "One-hot encoded", kind: "categorical" };
}

function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="modal-code">
      <code>{children}</code>
    </pre>
  );
}

interface FeatureExplainerModalProps {
  col: SetupColumn;
  colIndex: number;
  isTarget: boolean;
  targetName: string | null;
  inputNames: string[];
  /** LLM-generated explanation for this column, when available (else static fallback). */
  explanation?: FeatureExplanation | null;
  onAsk: (text: string) => void;
  onClose: () => void;
}

export function FeatureExplainerModal({
  col,
  colIndex,
  isTarget,
  targetName,
  inputNames,
  explanation,
  onAsk,
  onClose,
}: FeatureExplainerModalProps) {
  const t = deriveFeatureTreatment(col, colIndex, isTarget);
  const samples = sampleColumnValues(col.sourceFileName, col.name, 4);
  const ex = samples.length ? samples : null;

  // Prefer the LLM explanation (grounded in the real dataset values); the static body
  // below is the fallback when the assistant is unavailable or still loading.
  const llm = explanation && explanation.explanation.trim() ? explanation : null;

  let body: ReactNode;
  if (t.kind === "id") {
    body = (
      <>
        <p>
          This column looks like an identifier. It&apos;s useful for tracking individual rows, but
          it usually doesn&apos;t help the model learn meaningful patterns.
        </p>
        <p>For example, a value like:</p>
        <CodeBlock>{ex ? ex[0] : "CUST-10492"}</CodeBlock>
        <p>
          only tells us <em>which</em> row it is. It doesn&apos;t describe behaviour,
          spending, or the target you&apos;re predicting.
        </p>
        <p>
          Because of this, the system won&apos;t use <span className="mono">{col.name}</span> as an
          input column during training. It may still be kept behind the scenes so predictions can be
          linked back to the right row.
        </p>
        <CodeBlock>{"Used for tracking results: Yes\nUsed for model training:  No"}</CodeBlock>
      </>
    );
  } else if (t.kind === "joinkey") {
    body = (
      <>
        <p>
          <span className="mono">{col.name}</span> is the column used to line up rows across your
          files. It identifies which rows match, but the identifier itself doesn&apos;t describe
          anything predictive.
        </p>
        <CodeBlock>{ex ? ex.slice(0, 3).join("\n") : "C-1041\nC-1042\nC-1043"}</CodeBlock>
        <p>
          So it&apos;s used to <strong>join</strong> the files together, not as an input the model
          learns from.
        </p>
        <CodeBlock>{"Used for joining files: Yes\nUsed for model training: No"}</CodeBlock>
      </>
    );
  } else if (t.kind === "numeric") {
    body = (
      <>
        <p>This column contains numeric values, so the model can use it directly as an input column.</p>
        <p>For example:</p>
        <CodeBlock>{ex ? ex.slice(0, 3).join(", ") : "23, 41, 67"}</CodeBlock>
        <p>
          These numbers may carry useful information. The model can learn whether{" "}
          <span className="mono">{col.name}</span> is related to the target you&apos;re predicting
          {targetName ? (
            <>
              {" "}
              (<span className="mono">{targetName}</span>)
            </>
          ) : null}
          .
        </p>
        <p>
          Unlike an ID column, <span className="mono">{col.name}</span> describes something meaningful
          about the row.
        </p>
        <CodeBlock>
          {"Input column: " + col.name + "\nModel sees:   a numeric value\nExample:      " + (ex ? ex[0] : "41")}
        </CodeBlock>
      </>
    );
  } else if (t.kind === "categorical") {
    const cats = ex ? ex.slice(0, 4) : ["Month-to-month", "One year", "Two year"];
    const pick = cats[0];
    const safe = (s: string) => String(s).replace(/[^A-Za-z0-9]+/g, "_");
    body = (
      <>
        <p>This column contains categories such as:</p>
        <CodeBlock>{cats.join("\n")}</CodeBlock>
        <p>
          These categories don&apos;t have a numeric meaning. The system should <em>not</em> treat
          them like:
        </p>
        <CodeBlock>{cats.map((c, i) => c + " = " + (i + 1)).join("\n")}</CodeBlock>
        <p>
          That would wrongly suggest one category is mathematically greater than another. Instead, the
          system creates separate true/false columns.
        </p>
        <CodeBlock>
          {col.name +
            " = " +
            pick +
            "\n\n" +
            cats.map((c) => safe(col.name) + "_" + safe(c) + " = " + (c === pick ? "true" : "false")).join("\n")}
        </CodeBlock>
        <p>This lets the model learn the effect of each category without assuming a fake order.</p>
      </>
    );
  } else if (t.kind === "boolean") {
    const vals = ex ? ex.slice(0, 2) : ["Yes", "No"];
    body = (
      <>
        <p>This column has just two values:</p>
        <CodeBlock>{vals.join("\n")}</CodeBlock>
        <p>
          The system turns it into a single true/false column the model can use directly — no scaling
          or extra columns needed.
        </p>
        <CodeBlock>{"Input column: " + col.name + "\nModel sees:   true / false"}</CodeBlock>
      </>
    );
  } else {
    // target
    body = (
      <>
        <p>This column is the target the model should predict.</p>
        <CodeBlock>
          {ex
            ? ex
                .slice(0, 2)
                .map((v) => col.name + " = " + v)
                .join("\n")
            : col.name + " = Yes\n" + col.name + " = No"}
        </CodeBlock>
        <p>
          The model will use the other columns to learn patterns that help predict{" "}
          <span className="mono">{col.name}</span>.
        </p>
        <CodeBlock>
          {"Input columns:\n" +
            (inputNames && inputNames.length ? inputNames.slice(0, 6).join("\n") : "the other columns") +
            "\n\nTarget:\n" +
            col.name}
        </CodeBlock>
        <p>
          The target is not used as an input column — it&apos;s what the model learns to predict.
        </p>
      </>
    );
  }

  // Suggested follow-up prompts, specific to this column + its treatment.
  const cn = col.name;
  const promptsByKind: Record<TreatmentKind, string[]> = {
    id: [
      "Why is `" + cn + "` not used for training?",
      "Could `" + cn + "` ever be useful as an input column?",
      "How is `" + cn + "` used to track predictions?",
    ],
    joinkey: [
      "How is `" + cn + "` used to join the files?",
      "Why isn’t `" + cn + "` a model input column?",
      "What happens if `" + cn + "` values don’t match?",
    ],
    numeric: [
      "How will `" + cn + "` influence the prediction?",
      "Does `" + cn + "` need to be scaled?",
      "Show me the distribution of `" + cn + "`",
    ],
    categorical: [
      "What is one-hot encoding for `" + cn + "`?",
      "How many categories does `" + cn + "` have?",
      "Which `" + cn + "` value affects the target most?",
    ],
    boolean: [
      "How is `" + cn + "` turned into true/false?",
      "How balanced is `" + cn + "`?",
      "Does `" + cn + "` predict the target well?",
    ],
    target: [
      "Why is `" + cn + "` the prediction target?",
      "What metric is used to score `" + cn + "`?",
      "Which columns best predict `" + cn + "`?",
    ],
  };
  const prompts = promptsByKind[t.kind] || promptsByKind.numeric;
  const handleAsk = (text: string) => {
    onAsk(text);
    onClose();
  };

  return (
    <Modal
      titleId="feature-explainer-title"
      title={col.name}
      titleClassName="mono"
      onClose={onClose}
      footer={<ModalSuggest prompts={prompts} onAsk={handleAsk} render={renderInlineCode} />}
    >
      <div className="modal-body">
        <section>
          <div className="modal-eyebrow">ML treatment</div>
          {llm ? (
            <>
              <div className="modal-strong">{llm.treatmentLabel}</div>
              <Markdown text={llm.explanation} />
              {llm.example && llm.example.trim() && <CodeBlock>{llm.example}</CodeBlock>}
            </>
          ) : (
            <>
              <div className="modal-strong">{t.treatment}</div>
              <p className="small muted" style={{ marginBottom: 14 }}>
                Detected as <strong>{t.type}</strong>. Because of that, it will be treated as{" "}
                <strong>{t.treatment.toLowerCase()}</strong>.
              </p>
              {body}
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
