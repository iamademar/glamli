/**
 * Stage 5 — Predict (slice 10, master §8 Stage 5). Scores one participant-entered case
 * against the REAL selected model — or another leaderboard candidate they pick from the
 * "Predict with" dropdown — via `/api/predictions`, and shows the verified result.
 *
 * Layout (Predict redesign): the case is entered as a **spreadsheet row** rather than a
 * form (see PredictSheet), which makes the unit of prediction concrete — the participant
 * is adding a row to their own data and asking for the one cell they don't have. The
 * result rail beside it updates in place.
 *
 * The rail carries four things, in descending order of certainty:
 *   1. the verdict + the model's own class probabilities (deterministic, from WEKA);
 *   2. **what pushed it this way** — the submitted values located in the run's
 *      feature-attention bins, phrased as what the *training data* did there;
 *   3. **what would change it** — single-cell changes the backend re-scored and
 *      confirmed produce a different label (verified, so stated flatly);
 *   4. the Results Explainer's narrative and its limitations (an LLM interpretation,
 *      and the only part that is).
 * (2) and (3) are computed server-side and arrive with the prediction; both are empty on
 * runs with no feature-attention, in which case their panels are simply absent.
 *
 * The result and its explanation arrive in TWO beats. The POST returns as soon as WEKA has
 * scored the case (microseconds); the explanation is a multi-second LLM call the backend
 * runs detached, and `usePredictExplanation` re-reads the row until it lands. Awaiting it
 * inline is what used to leave the button reading "Predicting…" for many seconds.
 *
 * Reads/writes the workflow store; predictInputs are reconciled against the live schema.
 * Switching the dropdown clears the current result (it belonged to the previous model).
 * The confidence/action trust-calibration prompt has been removed — confidence is
 * measured outside the app.
 */
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { ApiError } from "@/api/client";
import { nominalValueShares } from "@/api/datasets";
import { getModelRun } from "@/api/modelRuns";
import { submitPrediction } from "@/api/predictions";
import type { CandidateResult, FlipHint, PredictionSignal } from "@/api/types";
import { Icon } from "@/components/Icon";
import { ASK_QUESTION_ATTR } from "@/features/assistant/screenContext";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useSessionStore } from "@/store/sessionStore";
import { useSchema } from "@/store/useSchema";
import { useWorkflowStore } from "@/store/workflowStore";

import { useWekaWarmup } from "@/api/useWekaWarmup";

import { PredictSheet } from "./PredictSheet";
import {
  buildPredictFields,
  buildPredictInputs,
  stripFieldKey,
  usePredictReconcile,
} from "./usePredict";
import { usePredictExplanation } from "./usePredictExplanation";
import { usePredictInfo } from "./usePredictInfo";

/** Percentage for display; the backend's rates are 0..1 shares. */
const pct = (n: number) => Math.round(n * 100);

/**
 * The conceptual question the "Predict with" model picker hands to point-and-ask, via the
 * field's `data-ask-question` attribute (see ASK_QUESTION_ATTR).
 *
 * Why the field declares at all: it is a plain `<div>` whose label, wrapper and `<select>`
 * match nothing in ASK_TARGET_SELECTOR, and — unlike the sheet card below it — there is no
 * `.card` ancestor to walk up to. So a click resolved to null and the control was silently
 * inert: no outline, no question, nothing. This declaration IS its opt-in, which is why it
 * is also the one thing keeping `.ask-mode .predict-model-field:hover` honest (that rule is
 * listed in OUTLINE_ONLY in askTargetParity.test.ts).
 *
 * PRIVACY — unlike `sheetQuestion` in PredictSheet.tsx, this one may name what it shows.
 * That function is strictly schema-only because its subtree renders real participant
 * values; here the option text is model METADATA — a WEKA algorithm label from the
 * registry, plus the baseline/best markers and a metric score — which the backend already
 * sends to the LLM verbatim when explaining results. Interpolating the label therefore adds
 * no exposure. It still must never reach for the participant's data, which it has no access
 * to: the question is a function of the label alone.
 *
 * Never returns null. The picker only renders when there are candidates, so whenever this
 * is on screen it must be askable; an unknown selection just drops that clause.
 */
export function modelPickerQuestion(selectedLabel: string | null): string {
  const selected = selectedLabel
    ? " I currently have `" + selectedLabel + "` selected."
    : "";
  return (
    "This screen lets me choose which of the trained models makes the prediction, and " +
    "the list marks one as best and one as baseline." +
    selected +
    " What does changing this model change about the prediction I get, and how should I " +
    "choose between them?"
  );
}

/**
 * The question the result card's answer line hands to point-and-ask, via
 * `data-ask-question` on `.predict-result-value`.
 *
 * Why it declares: the line is a plain `<div>`, so a click on it — or on the answer inside
 * it — resolved to the whole `.predict-result-card` and scraped everything AROUND the
 * answer: the confidence, the "what pushed it this way" heading, the flip hints with their
 * column names and values. The answer is the headline of this screen; it should be its own
 * question, not a paste of the card.
 *
 * PRIVACY — same footing as `confidenceQuestion` below: for a nominal target the predicted
 * value is a class label, which the module contract permits as assistant context and the
 * backend already sends to the LLM verbatim. For a numeric target it is the model's own
 * output, not a value read out of the participant's rows. Either way it is a computed
 * result, never a cell from their data.
 *
 * Never returns null — the line always renders inside a result card.
 */
export function answerQuestion(targetName: string, predicted: string | null): string {
  const column = targetName ? " for my `" + targetName + "` column" : "";
  const answer = predicted ? " `" + predicted + "`" : "";
  return (
    "The model predicted" +
    answer +
    column +
    " on the row I filled in. What does this answer actually mean, and what should I do " +
    "with it?"
  );
}

/**
 * The conceptual question the result card's confidence block hands to point-and-ask, via
 * `data-ask-question` on `.predict-conf-block`.
 *
 * Why the block declares at all: the confidence line and its bar are plain sibling
 * `<div>`s, so every click inside them — the line, the track, the fill, the class labels —
 * resolved to the whole `.predict-result-card` and asked one question about the answer,
 * the confidence, the split AND the "what pushed it this way" signals at once. The
 * confidence is the part of that card most likely to need explaining, so it gets to be
 * its own target.
 *
 * PRIVACY — unlike `sheetQuestion`, this one may name the class labels it shows. They
 * look like participant values, and are: they are the target column's distinct values.
 * But the module contract is "schema + verified summary + CLASS DISTRIBUTION, never raw
 * rows" (screenContext.ts) — the distribution is explicitly permitted context, and the
 * backend already sends these same labels to the LLM verbatim when explaining a
 * prediction (results_explainer_service._prediction_facts). What the rule bars is raw row
 * values, which a class label is not. Percentages come from `pct` so the question quotes
 * exactly the numbers on the bar.
 *
 * Never returns null: the block only renders when there is a confidence or a
 * distribution, so whenever it is on screen it must be askable. A regression result (no
 * distribution) falls back to asking about the confidence figure alone.
 */
export function confidenceQuestion(
  targetName: string,
  top: [string, number] | undefined,
  runner: [string, number] | undefined,
): string {
  const column = targetName ? " for my `" + targetName + "` column" : "";
  const tail =
    " What does that actually mean, and should I trust this prediction?";
  if (!top) {
    return (
      "The model reported how confident it is in the answer it just gave" + column + "." + tail
    );
  }
  const split = runner
    ? " and `" + runner[0] + "` with " + pct(runner[1]) + "%"
    : "";
  return (
    "The model says `" +
    top[0] +
    "` with " +
    pct(top[1]) +
    "% confidence" +
    split +
    column +
    "." +
    tail
  );
}

/**
 * A signal as a sentence about the training data.
 *
 * The phrasing carries the whole epistemic weight of this panel, so it stays descriptive:
 * rows *in this bin* were X% of the answer, against Y% overall. It never says the column
 * caused anything, and never claims to describe the model's internals — WEKA exposes no
 * per-instance attribution, and this is a comparison of observed rates, not one.
 */
function signalSentence(signal: PredictionSignal, answer: string): string {
  const { rate, baseRate, direction, binLabel } = signal;
  if (rate == null || baseRate == null) {
    return direction === "toward"
      ? `${binLabel} leans toward ${answer} in your data.`
      : `${binLabel} leans away from ${answer} in your data.`;
  }
  const comparison = direction === "toward" ? "more often than" : "less often than";
  return `In your data, rows with ${binLabel} were ${answer} ${pct(rate)}% of the time — ${comparison} the ${pct(baseRate)}% overall.`;
}

export function PredictStage() {
  const navigate = useNavigate();
  const { projectId } = useParams();
  const { track } = useTelemetry();
  const schema = useSchema();
  const files = useWorkflowStore((s) => s.files);
  const targetCol = useWorkflowStore((s) => s.targetCol);
  // Only for the sheet's declared point-and-ask question (see sheetQuestion).
  const taskType = useWorkflowStore((s) => s.taskType);
  const excludedCols = useWorkflowStore((s) => s.excludedCols);
  const runId = useWorkflowStore((s) => s.runId);
  const predictInputs = useWorkflowStore((s) => s.predictInputs);
  const setPredictInputs = useWorkflowStore((s) => s.setPredictInputs);
  const predictResult = useWorkflowStore((s) => s.predictResult);
  const setPredictResult = useWorkflowStore((s) => s.setPredictResult);
  const setLastPredictedTargetKey = useWorkflowStore((s) => s.setLastPredictedTargetKey);
  const predictModelId = useWorkflowStore((s) => s.predictModelId);
  const setPredictModelId = useWorkflowStore((s) => s.setPredictModelId);
  const runDone = useWorkflowStore((s) => s.runDone);

  const studySessionId = useSessionStore((s) => s.studySessionId);
  const datasetId = useWorkflowStore(
    (s) => s.files.find((f) => f.datasetId && f.status === "parsed")?.datasetId ?? null,
  );
  const { summaryFor, valuesFor, descriptionFor, leakageFor, seedReady } =
    usePredictInfo(datasetId);

  // A real, in-domain seed for one field from the WEKA summary (most-common nominal
  // value / numeric mean), or "" when there is no summary (mock fixtures).
  const seedForField = (columnName: string): string | number => {
    const summary = summaryFor(columnName);
    const shares = nominalValueShares(summary, 1);
    if (shares.length > 0) return shares[0].value;
    if (summary?.numeric?.mean != null) return summary.numeric.mean;
    return "";
  };

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limitationsOpen, setLimitationsOpen] = useState(false);
  const [candidates, setCandidates] = useState<CandidateResult[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  // True once a cell changes after a prediction: the answer on screen no longer
  // describes the row in the sheet, and saying so is more useful than quietly
  // leaving a stale number that looks current.
  const [stale, setStale] = useState(false);

  usePredictReconcile(schema, files, targetCol, seedForField, seedReady, excludedCols);

  // Both WEKA services scale to zero in Azure, and the only other warm-up ping fires on the
  // Upload stage — many minutes earlier, by which point they have scaled back down. Wake
  // them while the participant is still filling in the row (best-effort; see the hook).
  useWekaWarmup();

  // The prediction renders as soon as WEKA answers; the narrative is written by a detached
  // backend task and re-read here once it lands.
  const awaitingExplanation = usePredictExplanation(predictResult, setPredictResult);

  // Fetch the run's leaderboard once it's done, so the picker can offer every
  // candidate that actually trained — a plain GET (the SSE-subscribing useModelRun
  // is unnecessary since the run is already terminal by the time Predict is usable).
  // No candidates (an old run predating this feature, or none survived) means no
  // dropdown to show — omit modelId entirely so the server defaults to selected.
  useEffect(() => {
    if (!runDone || !runId) return;
    let cancelled = false;
    void getModelRun(runId).then((run) => {
      if (cancelled) return;
      const usable = run.candidates
        .filter((c) => !c.failed)
        .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
      setCandidates(usable);
      if (usable.length === 0) {
        setSelectedModelId(null);
        if (predictModelId !== null) setPredictModelId(null);
        return;
      }
      // Default to whatever was already chosen (a refresh mid-session), else the
      // run's selected/best model, else the top-ranked candidate.
      const fallback = run.report?.selectedModelId ?? usable[0].modelId;
      const initial =
        predictModelId && usable.some((c) => c.modelId === predictModelId)
          ? predictModelId
          : fallback;
      setSelectedModelId(initial);
      if (initial !== predictModelId) setPredictModelId(initial);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runDone, runId]);

  const onChangeModel = (id: string) => {
    setSelectedModelId(id);
    setPredictModelId(id);
    // The prior result belonged to the previously selected model.
    setPredictResult(null);
    setLimitationsOpen(false);
    setStale(false);
  };

  // Built before the empty-state early return so the hooks below run unconditionally
  // (Rules of Hooks). buildPredictFields returns [] when nothing is parsed.
  const visibleFields = buildPredictFields(schema, files, targetCol, excludedCols);

  if (schema.parsedCount === 0) {
    return (
      <div>
        <div className="stage-eyebrow">Stage 5 of 5</div>
        <h1 className="stage-title">Predict on a new row.</h1>
        <div className="card card-pad" style={{ marginTop: 18 }}>
          <p style={{ margin: 0, marginBottom: 12 }}>No data yet — go to Upload to add a CSV.</p>
          <button className="btn btn-primary" onClick={() => navigate(`/projects/${projectId}/upload`)}>
            Go to Upload <Icon name="arrow-right" size={14} />
          </button>
        </div>
      </div>
    );
  }

  const flat = [
    ...schema.sharedColumns.map((c) => ({ name: c.name, key: "shared:" + c.name })),
    ...schema.groups.flatMap((g) =>
      g.columns.map((c) => ({ name: c.name, key: g.fileId + ":" + c.name })),
    ),
  ];
  const targetEntry = flat.find((c) => c.key === targetCol) || flat[flat.length - 1];
  const targetName = targetEntry?.name ?? "";

  const onChangeField = (k: string, v: string | number) => {
    setPredictInputs({ ...useWorkflowStore.getState().predictInputs, [k]: v });
    if (predictResult) setStale(true);
  };

  const canPredict = runDone && Boolean(studySessionId && datasetId && runId) && !pending;

  const runPrediction = async () => {
    if (!studySessionId || !datasetId || !runId) {
      setError("Train a model first — head back to Run.");
      return;
    }
    setPending(true);
    setError(null);
    setLimitationsOpen(false);
    try {
      const result = await submitPrediction({
        studySessionId,
        datasetId,
        modelRunId: runId,
        inputs: buildPredictInputs(visibleFields, predictInputs),
        targetColumn: targetCol ? stripFieldKey(targetCol) : null,
        modelId: selectedModelId,
      });
      setPredictResult(result);
      setLastPredictedTargetKey(targetCol);
      setStale(false);
      track("prediction.submitted", { modelId: selectedModelId, fields: visibleFields.length });
      track("prediction.viewed", {
        predictionId: result.id,
        signals: result.signals?.length ?? 0,
        flipHints: result.flipHints?.length ?? 0,
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The prediction could not be run.");
    } finally {
      setPending(false);
    }
  };

  const resetForm = () => {
    const fresh: Record<string, string | number> = {};
    visibleFields.forEach((f) => {
      // Seed from the REAL WEKA summary so a reset always produces an in-domain value
      // (an empty or out-of-domain seed fails the model's nominal-domain check on the
      // next predict → a 502 loop). For categoricals the most-common value is
      // guaranteed valid; for numerics the mean is representative. Falls back to "" for
      // columns with no summary (e.g. mock fixtures), matching the reconcile path.
      fresh[f.key] = seedForField(f.name);
    });
    setPredictInputs(fresh);
    setPredictResult(null);
    setLimitationsOpen(false);
    setStale(false);
  };

  const toggleLimitations = () => {
    setLimitationsOpen((open) => {
      if (!open) track("prediction.explanation_viewed", { predictionId: predictResult?.id });
      return !open;
    });
  };

  // The predicted value to display: the class (nominal) or the numeric value.
  const predictedDisplay =
    predictResult == null
      ? null
      : predictResult.predictedClass ??
        (predictResult.predictedValue != null ? String(predictResult.predictedValue) : "—");

  // The two-ended confidence bar: for a nominal target we show the top class filling the
  // track with its % and the runner-up at the far end. For numeric / no-distribution we
  // fall back to the plain confidence % line only.
  const distEntries = predictResult?.distribution
    ? Object.entries(predictResult.distribution).sort((a, b) => b[1] - a[1])
    : [];
  const topClass = distEntries[0];
  const runnerUp = distEntries[1];

  const limitations = predictResult?.explanation?.limitations ?? [];
  const signals: PredictionSignal[] = predictResult?.signals ?? [];
  const flipHints: FlipHint[] = predictResult?.flipHints ?? [];

  return (
    <div>
      <div className="stage-eyebrow">Stage 5 of 5</div>
      <h1 className="stage-title">Predict on a new row.</h1>
      <p className="stage-lede">
        Here's a fresh row, laid out like your data. <strong>Edit any cell</strong>, then
        hit <strong>Predict</strong> — the model fills in{" "}
        <span className="mono">{targetName}</span> with its best guess.
      </p>

      <div className="predict-stack">
        <PredictSheet
          fields={visibleFields}
          values={predictInputs}
          onChange={onChangeField}
          targetName={targetName}
          taskType={taskType}
          predicted={predictedDisplay}
          stale={stale}
          summaryFor={summaryFor}
          valuesFor={valuesFor}
          descriptionFor={descriptionFor}
          leakageFor={leakageFor}
        />

        <div className="predict-sheet-actions">
          {candidates.length > 0 && (
            // Askable via this declaration alone — the field matches no
            // ASK_TARGET_SELECTOR entry, so without it a click here resolves to null and
            // the control is inert while armed. Paired with
            // `.ask-mode .predict-model-field:hover` in styles.css. No
            // data-no-chat-context: the options are model metadata, not participant data,
            // and are useful context for the assistant to read.
            <div
              className="xp-cfg-field predict-model-field"
              {...{
                [ASK_QUESTION_ATTR]: modelPickerQuestion(
                  candidates.find((c) => c.modelId === selectedModelId)?.modelLabel ?? null,
                ),
              }}
            >
              <label className="xp-cfg-label" htmlFor="predict-model-select">
                Predict with
              </label>
              <span className="xp-cfg-select-wrap">
                <select
                  id="predict-model-select"
                  className="xp-cfg-select"
                  value={selectedModelId ?? ""}
                  onChange={(e) => onChangeModel(e.target.value)}
                >
                  {candidates.map((c) => (
                    <option key={c.modelId} value={c.modelId}>
                      {c.modelLabel}
                      {c.isBaseline ? " · baseline" : ""}
                      {c.isSelected ? " · best" : ""}
                      {c.primaryMetricValue != null ? ` — ${c.primaryMetricValue.toFixed(3)}` : ""}
                    </option>
                  ))}
                </select>
              </span>
            </div>
          )}
          <div className="predict-sheet-submit">
            {!runDone && (
              <span className="small muted">
                Train the model first — head back to <strong>Run</strong>.
              </span>
            )}
            <button
              className="btn btn-primary"
              disabled={!canPredict}
              onClick={() => void runPrediction()}
            >
              <Icon name="sparkle" size={14} />{" "}
              {pending ? "Predicting…" : predictResult ? "Predict again" : "Predict this row"}
            </button>
          </div>
        </div>
        {error && (
          <p className="small predict-error" role="alert">
            {error}
          </p>
        )}

        {/* The answer is the last row, and it does not exist until there is one — no
            placeholder card holding space for a prediction that hasn't been made. */}
        {predictResult && (
          <div className="card card-pad predict-result-card">
            <div className="stage-eyebrow" style={{ marginBottom: 8 }}>
              Prediction
            </div>

            {stale && (
              <div className="predict-stale" role="status">
                You've changed a cell since this answer — hit{" "}
                <strong>Predict again</strong> to refresh it.
              </div>
            )}

            {/* Askable via the declaration alone — the line matches no
                ASK_TARGET_SELECTOR entry, so without it a click here (or on the answer
                inside it) resolves to the whole .predict-result-card and scrapes the
                confidence and evidence panels along with the answer. Paired with
                `.ask-mode .predict-result-value:hover`. */}
            <div
              className="predict-result-value"
              {...{ [ASK_QUESTION_ATTR]: answerQuestion(targetName, predictedDisplay) }}
            >
              <span className="mono">{targetName}</span>
              {" = "}
              <span className="predict-result-answer">{predictedDisplay}</span>
            </div>

            {/* The confidence figure and the bar that breaks it down are ONE thing to
                point at, so they share a declaring wrapper. Rendered when EITHER is
                present: a regression result has a confidence and no distribution, and
                would otherwise lose its declaration. The trailing margin moved here from
                .predict-conf; the 8px above stays inside so the line and bar don't merge.
                Askable via the declaration alone — the wrapper matches no
                ASK_TARGET_SELECTOR entry, so without it clicks resolve to the whole
                .predict-result-card. Paired with `.ask-mode .predict-conf-block:hover`. */}
            {(predictResult.confidence != null || topClass) && (
              <div
                className="predict-conf-block"
                style={{ marginBottom: 14 }}
                {...{
                  [ASK_QUESTION_ATTR]: confidenceQuestion(targetName, topClass, runnerUp),
                }}
              >
                {predictResult.confidence != null && (
                  <div className="small muted" style={{ marginBottom: 8 }}>
                    Model confidence: {pct(predictResult.confidence)}%
                  </div>
                )}

                {topClass && (
                  <div className="predict-conf">
                    <div className="progress-track predict-conf-track">
                      <div className="progress-fill" style={{ width: `${pct(topClass[1])}%` }} />
                    </div>
                    <div className="predict-conf-labels">
                      <span>
                        <span className="mono">{topClass[0]}</span> · {pct(topClass[1])}%
                      </span>
                      {runnerUp && (
                        <span>
                          <span className="mono">{runnerUp[0]}</span> · {pct(runnerUp[1])}%
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Deterministic evidence, before the LLM's interpretation of it. Both
                panels are absent rather than empty when the run has no attention
                data to ground them in. */}
            {signals.length > 0 && predictedDisplay && (
              <div className="predict-panel">
                <h3 className="predict-panel-title">What pushed it this way</h3>
                {signals.map((s) => (
                  <div className="predict-signal" key={`${s.column}:${s.value}`}>
                    <span className="predict-chip mono">{s.column}</span>
                    <span>{signalSentence(s, predictedDisplay)}</span>
                  </div>
                ))}
              </div>
            )}

            {flipHints.length > 0 && (
              <div className="predict-panel">
                <h3 className="predict-panel-title">Curious what would change it?</h3>
                {flipHints.map((h) => (
                  <p className="predict-flip" key={`${h.column}:${h.toValue}`}>
                    Setting <span className="predict-chip mono">{h.column}</span> to{" "}
                    <strong>{h.toValue}</strong> turns this into{" "}
                    <strong>{h.flipsTo}</strong>.
                  </p>
                ))}
              </div>
            )}

            {/* The narrative is written by a detached backend task (the participant is
                never made to wait on the LLM for a result WEKA already produced), so it
                arrives a beat after the prediction. Say so, rather than leaving a gap
                that reads as "nothing to explain". If it never arrives, this simply
                stops — the prediction stands on its own. */}
            {!predictResult.explanation && awaitingExplanation && (
              <div className="small muted" style={{ marginBottom: 14 }} aria-live="polite">
                Writing an explanation…
              </div>
            )}

            {predictResult.explanation && (
              <div className="predict-panel">
                <p style={{ marginTop: 0 }}>{predictResult.explanation.summary}</p>
                {limitations.length > 0 && (
                  <div className="predict-limitations">
                    <button
                      type="button"
                      className="predict-disclosure"
                      aria-expanded={limitationsOpen}
                      onClick={toggleLimitations}
                    >
                      <span className={`predict-caret${limitationsOpen ? " open" : ""}`}>
                        <Icon name="chevron-down" size={13} />
                      </span>
                      Limitations ({limitations.length})
                    </button>
                    {limitationsOpen && (
                      <ul style={{ marginTop: 6, marginBottom: 0 }}>
                        {limitations.map((l, i) => (
                          <li key={i} className="small">
                            {l}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}

            <hr className="predict-divider" />

            <div
              className="row predict-result-actions"
              style={{ gap: 8, alignItems: "center", marginTop: 4 }}
            >
              <button className="btn" onClick={resetForm}>
                <Icon name="refresh" size={13} /> Another row
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
