/**
 * Stage 3 (Clustering) — group-column explainer, ported from stages.jsx
 * GroupColumnModal. Opened by clicking the right-hand "new column" node on the
 * clustering Setup diagram. Explains what the `group` column will contain, why N
 * is decided at training time, and shows a small example table.
 */
import { Modal, ModalSuggest } from "@/components/Modal";
import { renderInlineCode } from "@/lib/columns";

import type { SetupColumn } from "./columns";

interface GroupColumnModalProps {
  rowNoun: string;
  inputCols: SetupColumn[];
  onAsk: (text: string) => void;
  onClose: () => void;
}

export function GroupColumnModal({ rowNoun, inputCols, onAsk, onClose }: GroupColumnModalProps) {
  // Pick 1-2 representative input columns to make the example feel grounded in
  // the actual file. Prefer a plausible-looking categorical and numeric column.
  const idCol = inputCols.find((c) => /id$/i.test(c.name))?.name || "customer_id";
  const numericCol =
    inputCols.find((c) => c.type === "numeric" && c.name !== idCol)?.name || "tenure_months";

  // Tiny example rows — value choices are illustrative only.
  const exampleRows = [
    { id: "C001", num: "24", group: "2" },
    { id: "C002", num: "6", group: "1" },
    { id: "C003", num: "41", group: "3" },
  ];

  const prompts = [
    "Why doesn't the model just predict a value like it does for classification?",
    "How does the system decide which rows go in the same group?",
    "Can I name the groups myself, or does the model name them?",
    "What if two rows look really similar but end up in different groups?",
  ];
  const handleAsk = (text: string) => {
    onAsk(text);
    onClose();
  };

  return (
    <Modal
      titleId="group-col-title"
      title={
        <>
          What&apos;s in the <span className="mono">group</span> column?
        </>
      }
      onClose={onClose}
      footer={<ModalSuggest prompts={prompts} onAsk={handleAsk} render={renderInlineCode} />}
    >
      <div className="modal-body">
        <section>
          <p>
            <span className="mono">group</span> — a new column the model will add to your data after
            training.
          </p>
          <p>
            <strong>What it will hold:</strong> each row will get a single value — a label that tells
            you which group that row belongs to. Rows with similar values across your input columns end
            up in the same group.
          </p>
          <p>
            <strong>How many groups?</strong> That&apos;s decided during training. The system tries a
            few different numbers and picks the one that splits {rowNoun} most cleanly. You&apos;ll see
            the final number, and what makes each group different, at the Run stage.
          </p>
          <div className="modal-eyebrow" style={{ marginTop: 18 }}>
            An example, once the model finishes
          </div>
          <p className="small muted" style={{ marginBottom: 8 }}>
            The <span className="mono">group</span> column might look like:
          </p>
          <div className="modal-code" style={{ padding: 0 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ background: "var(--surface-2)", color: "var(--text-3)" }}>
                  <th
                    style={{
                      textAlign: "left",
                      padding: "6px 10px",
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                    }}
                  >
                    {idCol}
                  </th>
                  <th
                    style={{
                      textAlign: "left",
                      padding: "6px 10px",
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                    }}
                  >
                    {numericCol}
                  </th>
                  <th
                    style={{
                      textAlign: "left",
                      padding: "6px 10px",
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                      color: "var(--text-3)",
                    }}
                  >
                    …
                  </th>
                  <th
                    style={{
                      textAlign: "left",
                      padding: "6px 10px",
                      fontFamily: "var(--font-mono)",
                      fontWeight: 600,
                      color: "var(--accent-ink)",
                    }}
                  >
                    group
                  </th>
                </tr>
              </thead>
              <tbody>
                {exampleRows.map((r, i) => (
                  <tr key={i} style={{ borderTop: i === 0 ? "none" : "1px solid var(--border)" }}>
                    <td style={{ padding: "6px 10px", fontFamily: "var(--font-mono)" }}>{r.id}</td>
                    <td style={{ padding: "6px 10px", fontFamily: "var(--font-mono)" }}>{r.num}</td>
                    <td
                      style={{
                        padding: "6px 10px",
                        fontFamily: "var(--font-mono)",
                        color: "var(--text-3)",
                      }}
                    >
                      …
                    </td>
                    <td
                      style={{
                        padding: "6px 10px",
                        fontFamily: "var(--font-mono)",
                        color: "var(--accent-ink)",
                        fontWeight: 600,
                      }}
                    >
                      {r.group}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted" style={{ marginTop: 12 }}>
            Each label (1, 2, 3…) refers to one of the groups the model found.
          </p>
        </section>
      </div>
    </Modal>
  );
}
