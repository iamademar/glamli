/**
 * Stage 4 — Run (plan 09, master §8 Stage 4). While training: the real named-state
 * timeline driven by useModelRun over SSE — no mock timers, no fake percentages.
 * Once complete: the single-page 6-question review (RunResults) — hero, leaderboard
 * with inline expansion, and the minimum-review sections, all inline (the old
 * Overview/Advanced tabs and their modals are gone). "Test it Out!" advances to
 * Predict once a model is trained.
 */
import { RUN_STEPS, runStepState } from "@/api/modelRuns";
import { useMe } from "@/app/RequireAuth";
import { Icon } from "@/components/Icon";
import { tierOf } from "@/features/domain/domainLabels";
import { useStageTransition } from "@/features/workflow/useStageTransition";

import { RunResults, RESULTS_HEADER } from "./RunResults";
import { useModelRun } from "./useModelRun";

export function RunStage() {
  const goToStage = useStageTransition();
  const me = useMe();
  const tier = tierOf(me.data?.mlExpertise);
  const { run, status, done, failed, error, notReady, notReadyReason, cancel, retry } =
    useModelRun();

  const report = run?.report ?? null;

  const onAdvancePredict = () => goToStage(5);

  return (
    <div>
      <div className="stage-eyebrow">Stage 4 of 5</div>
      <h1 className="stage-title">
        {done
          ? RESULTS_HEADER[tier].title
          : failed
            ? "The run didn't finish."
            : notReady
              ? "Nothing to run yet."
              : "Training your model."}
      </h1>
      <p className="stage-lede">
        {done
          ? RESULTS_HEADER[tier].lede
          : failed
            ? "Something went wrong while running the experiment. You can go back to Setup and try again."
            : notReady
              ? (notReadyReason ?? "Confirm an experiment plan in Setup before running it.")
              : "Running the approved experiment on real data. This takes a moment — each step below runs in order."}
      </p>

      {done && report && run ? (
        <RunResults run={run} report={report} onAdvancePredict={onAdvancePredict} />
      ) : failed ? (
        <div className="card card-pad">
          <div className="row" style={{ gap: 8, color: "var(--danger)", fontWeight: 500 }}>
            <Icon name="info" size={16} /> Run failed
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            {error ?? "The experiment could not be completed."}
          </p>
          {(run?.candidates ?? [])
            .filter((c) => c.failed && c.error)
            .map((c) => (
              <p
                key={c.modelId}
                className="muted mono"
                style={{ marginTop: 4, fontSize: 13 }}
              >
                {c.modelLabel}: {c.error}
              </p>
            ))}
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <button className="btn btn-sm btn-primary" onClick={retry}>
              Retry run
            </button>
            <button className="btn btn-sm" onClick={() => goToStage(3)}>
              Back to Setup
            </button>
          </div>
        </div>
      ) : notReady ? (
        <div className="card card-pad">
          <p className="muted">
            {notReadyReason ?? "Confirm an experiment plan in Setup before running it."}
          </p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-sm btn-primary" onClick={() => goToStage(3)}>
              Go to Setup
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div className="loading-stage" style={{ paddingBottom: 8 }}>
            <div className="loader" />
            <div className="muted">
              {status === "cancelled" ? "Cancelling…" : "Running…"}
            </div>
          </div>
          <div className="card card-pad">
            {RUN_STEPS.map((step) => {
              const state = status ? runStepState(status, step.status) : "idle";
              return (
                <div className={"status-line " + state} key={step.status}>
                  <span className="status-icon">
                    {state === "done" ? (
                      <Icon name="check" size={14} />
                    ) : state === "active" ? (
                      <span className="typing-dot" />
                    ) : (
                      <Icon name="circle" size={14} />
                    )}
                  </span>
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>
          {status && status !== "cancelled" && (
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn btn-sm" onClick={cancel}>
                Cancel run
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
