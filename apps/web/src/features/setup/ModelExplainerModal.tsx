/**
 * Stage 3 — model-explainer modal, ported from stages.jsx ModelExplainerModal.
 *
 * A 5-slide carousel anchored over the page. Reads `schema`, `targetEntry`, and
 * `task` (from inferTaskType) to template data-driven copy; the task kind flexes
 * the "Task type" / "How I'll check my work" slides for classification /
 * regression / multiclass. Arrow keys paginate; Esc / backdrop close via Modal.
 */
import { type ReactNode, useEffect, useState } from "react";

import { Icon } from "@/components/Icon";
import { Modal, ModalSuggest } from "@/components/Modal";
import { renderInlineCode } from "@/lib/columns";
import type { MergedSchema, TaskInfo } from "@/api/types";

import type { FlatCol } from "./columns";

interface Slide {
  eyebrow: string;
  strong: ReactNode | null;
  body: ReactNode;
  prompts: string[];
}

interface ModelExplainerModalProps {
  schema: MergedSchema;
  targetEntry: FlatCol;
  task: TaskInfo;
  rowNoun: string;
  onAsk: (text: string) => void;
  onClose: () => void;
}

export function ModelExplainerModal({
  schema,
  targetEntry,
  task,
  rowNoun,
  onAsk,
  onClose,
}: ModelExplainerModalProps) {
  const rows = schema.rows || 0;
  const trainRows = Math.round(rows * 0.7);
  const testRows = rows - trainRows;

  // Task-type-flexed copy. Strings are split into discrete blocks so the same
  // modal layout serves classification / regression / multiclass.
  let whatBody: ReactNode;
  let taskTitle: string;
  let taskCheckTitle: string;
  let taskCheckCopy: ReactNode;
  let taskWhy: ReactNode;
  if (task.kind === "classification") {
    whatBody = (
      <>
        <p>
          A model is a pattern-finder. I&apos;ll feed it thousands of past rows — what we knew about
          each {rowNoun.replace(/s$/, "")} and whether they ended up with{" "}
          <span className="mono">{targetEntry.name} = yes</span> — and it will figure out which
          patterns predict that result. Once it&apos;s learned those patterns, you can show it a new
          row and it&apos;ll guess whether <span className="mono">{targetEntry.name}</span> will be yes
          or no.
        </p>
        <p>
          In machine learning, this kind of pattern-finder is called a <strong>model</strong>.{" "}
          <em>Training</em> the model means showing it enough examples that it picks up the patterns;{" "}
          <em>using</em> the model means asking it to make a guess on a new row.
        </p>
        <p>
          You&apos;ve probably used a model before without calling it that. ChatGPT and Claude are also
          machine learning models — just much bigger ones, trained on text instead of tables. They
          learned their patterns from billions of sentences; yours will learn from your{" "}
          <strong>{rows.toLocaleString()}</strong> rows. Same basic idea, very different scale and
          purpose. Yours doesn&apos;t write essays — it answers one specific yes/no question about your{" "}
          {rowNoun}.
        </p>
      </>
    );
    taskTitle = "Classification (yes/no)";
    taskWhy = (
      <>
        I&apos;ll learn to predict one of two answers for each row: will{" "}
        <span className="mono">{targetEntry.name}</span> be yes, or won&apos;t it?
        <br />
        <br />
        Why this? <span className="mono">{targetEntry.name}</span> only contains two values, so this is
        a yes/no question.
      </>
    );
    taskCheckTitle = "Accuracy + F1-score";
    taskCheckCopy = (
      <>
        <p>
          I&apos;ll measure how often the model&apos;s prediction matches the real answer. F1-score is
          a fairer measure when yes/no answers aren&apos;t evenly split — useful here because the two
          answers usually aren&apos;t 50/50.
        </p>
        <p>
          I&apos;ll use F1-score to pick the winning model. When I try several pattern-finders on your
          data, the one with the highest F1-score is the one I&apos;ll keep and show you at the end.
        </p>
      </>
    );
  } else if (task.kind === "regression") {
    whatBody = (
      <>
        <p>
          A model is a pattern-finder. I&apos;ll feed it thousands of past rows — what we knew about
          each {rowNoun.replace(/s$/, "")} and the actual number for{" "}
          <span className="mono">{targetEntry.name}</span> — and it will figure out which patterns
          predict that number. Once it&apos;s learned, you can show it a new row and it&apos;ll guess
          what <span className="mono">{targetEntry.name}</span> will be.
        </p>
        <p>
          In machine learning, this kind of pattern-finder is called a <strong>model</strong>.{" "}
          <em>Training</em> the model means showing it enough examples that it picks up the patterns;{" "}
          <em>using</em> the model means asking it to make a guess on a new row.
        </p>
        <p>
          You&apos;ve probably used a model before without calling it that. ChatGPT and Claude are also
          machine learning models — just much bigger ones, trained on text instead of tables. They
          learned their patterns from billions of sentences; yours will learn from your{" "}
          <strong>{rows.toLocaleString()}</strong> rows. Same basic idea, very different scale and
          purpose. Yours doesn&apos;t write essays — it answers one specific question: what&apos;s the
          number for <span className="mono">{targetEntry.name}</span>?
        </p>
      </>
    );
    taskTitle = "Regression (a number)";
    taskWhy = (
      <>
        I&apos;ll learn to predict a number for each row&apos;s{" "}
        <span className="mono">{targetEntry.name}</span>.
        <br />
        <br />
        Why this? <span className="mono">{targetEntry.name}</span> is a numeric column, so the model
        has to predict a value rather than a category.
      </>
    );
    taskCheckTitle = "RMSE (root mean squared error)";
    taskCheckCopy = (
      <>
        <p>
          I&apos;ll measure how far the model&apos;s predicted numbers tend to be from the real
          numbers. Lower is better — RMSE in the same units as{" "}
          <span className="mono">{targetEntry.name}</span>.
        </p>
        <p>
          I&apos;ll use RMSE to pick the winning model. When I try several pattern-finders on your
          data, the one with the lowest RMSE is the one I&apos;ll keep and show you at the end.
        </p>
      </>
    );
  } else {
    // multiclass / fallback
    whatBody = (
      <>
        <p>
          A model is a pattern-finder. I&apos;ll feed it thousands of past rows — what we knew about
          each {rowNoun.replace(/s$/, "")} and which category they fell into for{" "}
          <span className="mono">{targetEntry.name}</span> — and it will figure out which patterns
          predict each category. Once it&apos;s learned, you can show it a new row and it&apos;ll guess
          the category.
        </p>
        <p>
          In machine learning, this kind of pattern-finder is called a <strong>model</strong>.{" "}
          <em>Training</em> the model means showing it enough examples that it picks up the patterns;{" "}
          <em>using</em> the model means asking it to make a guess on a new row.
        </p>
        <p>
          You&apos;ve probably used a model before without calling it that. ChatGPT and Claude are also
          machine learning models — just much bigger ones, trained on text instead of tables. They
          learned their patterns from billions of sentences; yours will learn from your{" "}
          <strong>{rows.toLocaleString()}</strong> rows. Same basic idea, very different scale and
          purpose. Yours doesn&apos;t write essays — it picks one of a few categories for{" "}
          <span className="mono">{targetEntry.name}</span>.
        </p>
      </>
    );
    taskTitle = "Classification (one of N categories)";
    taskWhy = (
      <>
        I&apos;ll learn to predict which category <span className="mono">{targetEntry.name}</span>{" "}
        belongs to for each row.
        <br />
        <br />
        Why this? <span className="mono">{targetEntry.name}</span> is a categorical column with more
        than two values, so the model picks one of several answers.
      </>
    );
    taskCheckTitle = "Macro F1-score";
    taskCheckCopy = (
      <>
        <p>
          I&apos;ll measure how well the model identifies each category, averaged so rare categories
          count as much as common ones.
        </p>
        <p>
          I&apos;ll use macro F1-score to pick the winning model. When I try several pattern-finders on
          your data, the one with the highest macro F1 is the one I&apos;ll keep and show you at the
          end.
        </p>
      </>
    );
  }

  // Each section is one slide in the carousel.
  const tname = targetEntry.name;
  const slides: Slide[] = [
    {
      eyebrow: "What's a model?",
      strong: null,
      body: whatBody,
      prompts: [
        "What is a machine learning model?",
        "How is this different from ChatGPT?",
        "What does “training” actually do?",
      ],
    },
    {
      eyebrow: "How I'll find the right one",
      strong: null,
      body: (
        <>
          <p>
            There isn&apos;t just one kind of pattern-finder — there are dozens (decision trees, random
            forests, gradient boosting, and so on). Each one notices patterns in a slightly different
            way.
          </p>
          <p>
            When you hit <strong>Run</strong>, I&apos;ll try several of them on your data, score how
            well each one predicts <span className="mono">{targetEntry.name}</span>, and keep the one
            that scores highest. You don&apos;t have to pick — I&apos;ll do the comparing and tell you
            which one won and why.
          </p>
        </>
      ),
      prompts: [
        "Which models will you try?",
        "What is gradient boosting?",
        "How do you decide which model wins?",
      ],
    },
    {
      eyebrow: "Task type",
      strong: taskTitle,
      body: <p>{taskWhy}</p>,
      prompts: [
        "Why is predicting `" + tname + "` a " + task.kind + " task?",
        "What if I picked a different target?",
        "What does a " + task.kind + " model output?",
      ],
    },
    {
      eyebrow: "How I'll check my work",
      strong: taskCheckTitle,
      body: taskCheckCopy,
      prompts: [
        "What is " + taskCheckTitle + "?",
        "Why not just use accuracy?",
        "What score would be good for `" + tname + "`?",
      ],
    },
    {
      eyebrow: "How I'll train and test",
      strong: "Train on 70% · test on 30%",
      body: (
        <p>
          I&apos;ll use about <strong>{trainRows.toLocaleString()}</strong> {rowNoun} to learn
          patterns, then test on the other <strong>{testRows.toLocaleString()}</strong> that the model
          hasn&apos;t seen. The test scores tell us how the model behaves on new data, not just data
          it&apos;s already memorised.
        </p>
      ),
      prompts: [
        "Why split into train and test?",
        "What is overfitting?",
        "Why 70/30 and not another split?",
      ],
    },
  ];

  const [slideIdx, setSlideIdx] = useState(0);
  const total = slides.length;
  const atFirst = slideIdx === 0;
  const atLast = slideIdx === total - 1;

  // Arrow-key paginate. Esc-to-close lives on the shared Modal.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") setSlideIdx((i) => (i > 0 ? i - 1 : i));
      else if (e.key === "ArrowRight") setSlideIdx((i) => (i < total - 1 ? i + 1 : i));
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [total]);

  const goPrev = () => {
    if (!atFirst) setSlideIdx((i) => i - 1);
  };
  const goNext = () => {
    if (!atLast) setSlideIdx((i) => i + 1);
  };

  const slide = slides[slideIdx];
  const handleAsk = (text: string) => {
    onAsk(text);
    onClose();
  };

  const footer = (
    <>
      <ModalSuggest prompts={slide.prompts} onAsk={handleAsk} render={renderInlineCode} />
      <div className="modal-footer">
        <button
          className="btn btn-ghost btn-icon"
          onClick={goPrev}
          disabled={atFirst}
          title="Previous"
          aria-label="Previous section"
        >
          <Icon name="arrow-right" size={14} style={{ transform: "scaleX(-1)" }} />
        </button>
        <div className="modal-dots" role="tablist" aria-label="Section">
          {slides.map((s, i) => (
            <button
              key={i}
              role="tab"
              aria-selected={i === slideIdx}
              aria-label={s.eyebrow}
              className={"modal-dot " + (i === slideIdx ? "active" : "")}
              onClick={() => setSlideIdx(i)}
            />
          ))}
        </div>
        <div className="modal-counter">
          {slideIdx + 1} of {total}
        </div>
        <button
          className="btn btn-ghost btn-icon"
          onClick={goNext}
          disabled={atLast}
          title="Next"
          aria-label="Next section"
        >
          <Icon name="arrow-right" size={14} />
        </button>
      </div>
    </>
  );

  return (
    <Modal
      titleId="model-explainer-title"
      title="How the model is set up"
      onClose={onClose}
      footer={footer}
    >
      <div className="modal-body modal-body-slide">
        <section>
          <div className="modal-eyebrow">{slide.eyebrow}</div>
          {slide.strong && <div className="modal-strong">{slide.strong}</div>}
          {slide.body}
        </section>
      </div>
    </Modal>
  );
}
