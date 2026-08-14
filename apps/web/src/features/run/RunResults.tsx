/**
 * Run results — the done-state of Stage 4 as a single scrolling review page.
 * Replaces the old Overview/Advanced tabs + three modals: a hero card (best model,
 * verdict badge, stat tiles), TOC chips, then the SIX minimum-review questions
 * inline (baseline → unseen data → mistakes → weak spots → learned features →
 * usefulness), each in the register of the user's mlExpertise profile setting
 * (beginner/intermediate/advanced — reviewCopy.ts). There is deliberately no
 * in-page toggle for the REGISTER: the wording is fixed by the profile. The hero's
 * stat tiles do carry a per-card "More detail" disclosure (see TILE_CUT), which is a
 * different thing — it reveals more of the same tiles, it never rewords them.
 *
 * Data: the verified ModelReport + candidates from the run and the winner's cached
 * Model Card (verdict, minority recall, class labels, answer sentences) — all existing
 * endpoints, all non-blocking: each section degrades gracefully while its data loads or on error.
 * Leaderboard rows expand inline (lazy per-candidate card fetch); there is no
 * per-candidate modal any more.
 */
import { useState, type ReactNode } from "react";

import type { MlExpertise } from "@/api/auth";
import type { CandidateResult, ModelCard, ModelReport, ModelRun } from "@/api/types";
import { Icon } from "@/components/Icon";
import { ChatPills } from "@/features/explore/ChatPills";
import { useMe } from "@/app/RequireAuth";
import { ASK_SKIP_ATTR } from "@/features/assistant/screenContext";
import { tierOf } from "@/features/domain/domainLabels";
import { useDatasetFamiliarity } from "@/features/upload/useDatasetFamiliarity";
import { emit } from "@/lib/telemetryClient";

import { FeatureAttention } from "./FeatureAttention";
import { Leaderboard } from "./Leaderboard";
import { useCandidateCard } from "./useCandidateCard";
import {
  attentionIntro,
  modelFamilyBlurb,
  reviewCopy,
  RESULTS_HEADER,
  STATUS_CLASS,
  STATUS_LABEL,
  TOC_LABELS,
  type ReviewCopyContext,
} from "./reviewCopy";
import {
  formatScore,
  generalizesBand,
  learningCurveRead,
  lowerIsBetter,
  majorityShare,
  metricInline,
  metricLabel,
  perClassMetrics,
  signedDelta,
  verdictBand,
} from "./reviewMetrics";
import {
  ConfusionTable,
  ErrorPlot,
  FeatureBars,
  FoldSpread,
  MinorityStrip,
} from "./reviewVisuals";

export { RESULTS_HEADER };

/* ------------------------------------------------------------------ hero --- */

/**
 * How many hero stat tiles surface before the "More detail" toggle, per tier. Advanced
 * sees everything up front: Infinity makes `slice(0, cut)` the whole list and `slice(cut)`
 * empty, so the hidden-empty guard in HeroStatTiles drops its toggle with no special case.
 */
const TILE_CUT: Record<MlExpertise, number> = {
  beginner: 3,
  intermediate: 5,
  advanced: Infinity,
};

/** One hero stat tile. Built in priority order, then cut at the tier's threshold. */
interface HeroTile {
  key: string;
  label: ReactNode;
  value: ReactNode;
  note: ReactNode;
  bad?: boolean;
}

function renderTile(t: HeroTile) {
  return (
    <div className="rr-stat-tile" key={t.key}>
      <div className="rr-stat-label">{t.label}</div>
      <div className={"rr-stat-value" + (t.bad ? " bad" : "")}>{t.value}</div>
      <div className="rr-stat-note">{t.note}</div>
    </div>
  );
}

function HeroStatTiles({
  report,
  winner,
  card,
  isClassification,
  tier,
}: {
  report: ModelReport;
  winner: CandidateResult | null;
  card: ModelCard | null;
  isClassification: boolean;
  tier: MlExpertise;
}) {
  // Above the early return below: the card arrives from a second query, so the tile count
  // grows mid-life (5 → 6) and a hook after the return would change order between renders.
  const [open, setOpen] = useState(false);

  const cv = winner?.cvVariation;
  const recall = card?.minorityClassRecall;
  const secondaries = Object.entries(winner?.secondaryMetrics ?? {});

  // Priority order, not the historical DOM order: a weak minority recall outranks the
  // cross-validation spread. Under the beginner cut of 3 the old order would have hidden
  // recall from beginners alone — the tier least able to infer the risk would be the only
  // one it was concealed from. CV is a methodology stat with a fuller home in Q2 below.
  const tiles: HeroTile[] = [
    {
      key: "primary",
      label: metricLabel(report.primaryMetricName),
      // Tier-aware: beginners read a percentage where the metric is one, so this tile and
      // the Q1 sentence below it quote the same number the same way.
      value: formatScore(report.primaryMetricValue, report.primaryMetricName, tier),
      note: "on the hold-out rows",
    },
    {
      key: "baseline",
      label: "Baseline",
      value: formatScore(report.baselineMetricValue, report.primaryMetricName, tier),
      note: isClassification ? "always guessing the common answer" : "predicting the average",
    },
    ...(recall
      ? [
          {
            key: "recall",
            label: `“${recall.classLabel}” recall`,
            value: `${Math.round(recall.recall * 100)}%`,
            note: `of real ${recall.classLabel} rows caught`,
            bad: recall.recall < 0.5,
          },
        ]
      : []),
    ...(cv
      ? [
          {
            key: "cv",
            label: "CV mean ± sd",
            value: (
              <>
                {cv.mean.toFixed(3)} <span className="rr-stat-sub">± {cv.std.toFixed(3)}</span>
              </>
            ),
            note: `${cv.folds}-fold cross-validation`,
          },
        ]
      : []),
    // Secondary metrics the user chose in Setup — reported for context, they did not
    // decide the winner.
    ...secondaries.map(([id, value]) => ({
      key: `sec-${id}`,
      label: metricLabel(id),
      value: value.toFixed(3),
      note: "for context",
    })),
  ];

  const cut = TILE_CUT[tier];
  const shown = tiles.slice(0, cut);
  const hidden = tiles.slice(cut);

  // Advanced, and any run too thin to reach the cut (regression with no CV and no
  // secondaries is two tiles), get the plain single grid — never a toggle revealing
  // nothing. Identical DOM to the pre-disclosure hero in those cases.
  if (hidden.length === 0) return <div className="rr-stat-tiles">{shown.map(renderTile)}</div>;

  return (
    <>
      <div className="rr-stat-tiles">{shown.map(renderTile)}</div>
      <div className="rr-stat-more">
        <button
          type="button"
          className="rr-stat-disclosure"
          aria-expanded={open}
          aria-controls="rr-stat-extra"
          // Chrome, not content: point-and-ask skips this so a click toggles the tiles
          // instead of seeding "What does 'Less detail' mean?". The tiles it reveals are
          // askable individually. Presence is the signal, so "" is the right value.
          {...{ [ASK_SKIP_ATTR]: "" }}
          onClick={() => {
            const next = !open;
            setOpen(next);
            // Expand only — a collapse is not a disclosure and would double-count.
            if (next) {
              emit("subview.opened", { subview: "hero_stats_detail", tier }, { stage: "run" });
            }
          }}
        >
          <span className={"rr-stat-caret" + (open ? " open" : "")}>
            <Icon name="chevron-down" size={13} />
          </span>
          {open ? "Less detail" : `More detail (${hidden.length})`}
        </button>
      </div>
      {/* `hidden` rather than a conditional render, so aria-controls always resolves to a
          real element. Needs .rr-stat-tiles[hidden] in the CSS — display:grid beats the
          user-agent [hidden] rule. */}
      <div id="rr-stat-extra" className="rr-stat-tiles" hidden={!open}>
        {hidden.map(renderTile)}
      </div>
    </>
  );
}

/* -------------------------------------------------------------- sections --- */

function SectionHeader({
  id,
  number,
  title,
  intro,
}: {
  id: string;
  number: string;
  title: string;
  intro: string;
}) {
  return (
    <>
      <div className="rr-section-head" id={id}>
        <span className="rr-section-number mono">{number}</span>
        <h2 className="rr-section-title">{title}</h2>
      </div>
      <p className="rr-section-intro">{intro}</p>
    </>
  );
}

/* ------------------------------------------------------------------ page --- */

export function RunResults({
  run,
  report,
  onAdvancePredict,
}: {
  run: ModelRun;
  report: ModelReport;
  onAdvancePredict: () => void;
}) {
  const me = useMe();
  const tier = tierOf(me.data?.mlExpertise);
  const showInt = tier !== "beginner";
  const showAdv = tier === "advanced";

  const candidates = run.candidates ?? [];
  const winner = candidates.find((c) => c.isSelected) ?? null;
  const { data: winnerCard } = useCandidateCard(run.id, winner);

  const isClassification = report.confusionMatrix != null || report.classDistribution != null;
  const majority = majorityShare(report.classDistribution);
  const minority = winnerCard?.minorityClassRecall ?? null;
  const cv = winner?.cvVariation ?? null;

  // Q2's closing clause keys off how well the user says they know THIS dataset. Read-only:
  // the answer is collected by Upload's required modal (and re-collected by Explore when a
  // deep link skips it), never written here. Gate on `checked` rather than reading
  // `existing` directly — it starts null while the GET is in flight, so an ungated read
  // would render the clause-less sentence and then grow a clause a moment later.
  const familiarityApi = useDatasetFamiliarity(run.datasetId);
  const familiarity = familiarityApi.checked ? familiarityApi.existing : null;

  const metricName = report.primaryMetricName;
  // Friendly display label for the metric ("Weighted F1"); `metricName` stays the raw id
  // for the direction/curve logic below.
  const metricNameLabel = metricLabel(metricName);
  // Direction-aware: for an error metric (rmse/mae) the model beats the floor by scoring
  // LOWER, not higher. `verdictBand` below applies the same rule to reach Q1's verdict.
  const worseMetric = lowerIsBetter(metricName);

  const ctx: ReviewCopyContext = {
    // The friendly label so all review copy reads "Weighted F1", not the raw "f1". Direction
    // logic still keys off the raw id (`metricName` above).
    metricName: metricNameLabel,
    metricInline: metricInline(metricName),
    bestScore: report.primaryMetricValue.toFixed(3),
    baselineScore: report.baselineMetricValue.toFixed(3),
    // Q1 quotes these, so they match the hero tiles above rather than the leaderboard's
    // always-decimal rows.
    bestDisplay: formatScore(report.primaryMetricValue, metricName, tier),
    baselineDisplay: formatScore(report.baselineMetricValue, metricName, tier),
    // Stricter than a plain "did it beat the floor": a hairline win reads "barely".
    verdict: verdictBand(report.primaryMetricValue, report.baselineMetricValue, metricName),
    uplift: signedDelta(report.primaryMetricValue, report.baselineMetricValue),
    lowerIsBetter: worseMetric,
    taskType: isClassification ? "classification" : "regression",
    majorityLabel: majority?.label ?? null,
    majorityPct: majority ? Math.round(majority.share * 100) : null,
    minorityLabel: minority?.classLabel ?? null,
    // Miss rate, not recall — Q3 asks what it gets WRONG, so the intro quotes the share it
    // misses. Guard on actual > 0: a class with no hold-out rows would divide by zero.
    minorityMissedPct:
      minority && minority.actual > 0
        ? Math.round((minority.missed / minority.actual) * 100)
        : null,
    folds: cv?.folds ?? null,
    candidateCount: candidates.length,
    // Q2's verdict. Unlike Q1's, this one IS derived from the fold block — it is the only
    // generalisation evidence the run produces — which is why the two fields below travel
    // with it: the folds are scored in accuracy/rmse whatever the plan's primary metric is,
    // so Q2 has to name its own metric rather than borrowing `metricName` above.
    generalizes: generalizesBand(cv),
    cvMetricInline: cv ? metricInline(cv.metric) : null,
    cvRangeDisplay: cv
      ? `${formatScore(cv.min, cv.metric, tier)} and ${formatScore(cv.max, cv.metric, tier)}`
      : null,
    familiarity,
  };
  const copy = reviewCopy(tier, ctx);

  const classLabels = winnerCard?.classLabels ?? null;
  const confusion = winnerCard?.confusionMatrix ?? report.confusionMatrix;
  const perClass =
    showAdv && confusion && classLabels && confusion.length === classLabels.length
      ? perClassMetrics(confusion, classLabels)
      : null;
  const curveRead = learningCurveRead(report.learningCurve, metricName);

  // §05 "what it paid attention to". When present it replaces the flat FeatureBars, and
  // its own lede (base-rate / target-mean framing) supersedes the generic q5 intro.
  const attention = report.featureAttention ?? null;
  const q5Intro =
    attention && attention.features.length > 0
      ? attention.taskType === "classification"
        ? attentionIntro(tier, {
            taskType: "classification",
            focusLabel: attention.focusClass ?? minority?.classLabel ?? null,
            basePct:
              attention.focusClass && attention.baseRates?.[attention.focusClass] != null
                ? Math.round(attention.baseRates[attention.focusClass] * 100)
                : null,
          })
        : attentionIntro(tier, {
            taskType: "regression",
            targetName: null,
            targetMean:
              attention.targetMean != null
                ? attention.targetMean.toLocaleString()
                : null,
          })
      : copy.q5.intro;

  const prompts = [
    `Is ${ctx.bestScore} good enough to ship?`,
    ...(minority ? [`What would push “${minority.classLabel}” recall higher?`] : []),
    "Could I force the system to use a different model?",
  ];

  return (
    <div className="rr-page">
      {/* ------------------------------------------------------------ hero --- */}
      <section className="card rr-hero">
        <div className="rr-hero-main">
          <div className="rr-hero-check">
            <Icon name="check" size={20} />
          </div>
          <div className="rr-hero-body">
            <div className="rr-hero-title">
              <span className="muted">Best model:</span>{" "}
              <strong className="mono">{report.selectedModelLabel}</strong>
            </div>
            <p className="rr-hero-blurb">
              {modelFamilyBlurb(tier, report.selectedModelLabel, candidates.length)}
            </p>
            {winnerCard && (
              <div className={"rr-verdict-pill " + STATUS_CLASS[winnerCard.verdict.status]}>
                {STATUS_LABEL[winnerCard.verdict.status]}: {winnerCard.verdict.headline}
              </div>
            )}
          </div>
          <button className="btn btn-primary rr-cta" onClick={onAdvancePredict}>
            <Icon name="sparkle" size={16} /> Test it Out!
          </button>
        </div>
        <HeroStatTiles
          report={report}
          winner={winner}
          card={winnerCard ?? null}
          isClassification={isClassification}
          tier={tier}
        />
      </section>

      {/* ------------------------------------------------------------- toc --- */}
      <nav className="rr-toc" aria-label="Review questions">
        {TOC_LABELS.map((t) => (
          <a key={t.href} href={t.href} className="rr-toc-chip">
            {t.label}
          </a>
        ))}
      </nav>

      {/* -------------------------------------------------------------- q1 --- */}
      <section className="rr-section">
        <SectionHeader id="q1" number="01" title={copy.q1.title} intro={copy.q1.intro} />
        <Leaderboard
          runId={run.id}
          report={report}
          candidates={candidates}
          winnerCard={winnerCard ?? null}
          tier={tier}
          metricNameLabel={metricNameLabel}
        />
      </section>

      {/* -------------------------------------------------------------- q2 --- */}
      <section className="rr-section">
        <SectionHeader id="q2" number="02" title={copy.q2.title} intro={copy.q2.intro} />
        <div className="card card-pad rr-foldspread-card">
          {cv ? (
            <>
              <FoldSpread cv={cv} tier={tier} />
              <p className="rr-verdict-line">
                {winnerCard?.cvVariation?.answer ?? winnerCard?.generalization.answer ?? (
                  <>
                    Across {cv.folds} folds {cv.metric} ranged {cv.min.toFixed(3)}–
                    {cv.max.toFixed(3)} (mean {cv.mean.toFixed(3)}, sd {cv.std.toFixed(3)}).
                  </>
                )}
              </p>
            </>
          ) : (
            <p className="rr-verdict-line">
              {winnerCard?.generalization.answer ??
                "Per-fold cross-validation results are not available for this run."}
            </p>
          )}
          {showAdv && (
            <p className="muted small rr-adv-note">
              {cv ? `${cv.folds}-fold cross-validation, single seed. ` : ""}
              {curveRead ? `${curveRead} ` : ""}A temporal split has not been run — worth doing
              if your data drifts over time.
            </p>
          )}
        </div>
      </section>

      {/* -------------------------------------------------------------- q3 --- */}
      <section className="rr-section">
        <SectionHeader id="q3" number="03" title={copy.q3.title} intro={copy.q3.intro} />
        {isClassification ? (
          <>
            <div className="rr-mistakes-grid">
              <div className="card card-pad">
                {confusion && classLabels ? (
                  <>
                    <ConfusionTable matrix={confusion} labels={classLabels} />
                    <p className="muted small rr-confusion-caption">
                      Green cells are correct answers; red cells are its mistakes, measured on
                      the hold-out rows.
                    </p>
                  </>
                ) : (
                  <p className="muted">
                    {winnerCard?.errors.answer ?? "Loading the error breakdown…"}
                  </p>
                )}
              </div>
              {minority && <MinorityStrip recall={minority} />}
            </div>
            {perClass && classLabels && (
              <div className="card card-pad rr-indent rr-perclass">
                <div className="rr-table-eyebrow">Per-class metrics · hold-out</div>
                <table className="rr-perclass-table">
                  <thead>
                    <tr>
                      <th>class</th>
                      <th>precision</th>
                      <th>recall</th>
                      <th>F1</th>
                      <th>support</th>
                    </tr>
                  </thead>
                  <tbody>
                    {perClass.map((m) => (
                      <tr key={m.label} className="mono">
                        <td>{m.label}</td>
                        <td>{m.precision.toFixed(3)}</td>
                        <td className={m.recall < 0.5 ? "bad" : ""}>{m.recall.toFixed(3)}</td>
                        <td>{m.f1.toFixed(3)}</td>
                        <td>{m.support.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <div className="card card-pad">
            {winnerCard?.residualPoints && winnerCard.residualPoints.length > 0 ? (
              <div className="mc-errorplot-wrap">
                <ErrorPlot points={winnerCard.residualPoints} />
                <div className="mc-errorplot-caption muted small">
                  Actual (x) vs predicted (y). Points on the diagonal are exact.
                </div>
              </div>
            ) : null}
            <p className="rr-verdict-line">
              {winnerCard?.errors.answer ?? "Loading the error breakdown…"}
            </p>
          </div>
        )}
      </section>

      {/* -------------------------------------------------------------- q4 --- */}
      <section className="rr-section">
        <SectionHeader id="q4" number="04" title={copy.q4.title} intro={copy.q4.intro} />
        <div className="rr-stack">
          {isClassification && report.classDistribution && majority && (
            <div className="card card-pad">
              <div className="rr-card-title">
                {minority
                  ? `The rare class — only ~${100 - (ctx.majorityPct ?? 0)}% of your rows are “${minority.classLabel}”`
                  : "How the classes are balanced"}
              </div>
              <ClassBalanceBar distribution={report.classDistribution} />
              {minority && (
                <p className="rr-card-note">
                  With so few “{minority.classLabel}” examples to learn from, the model plays it
                  safe and leans “{majority.label}.” That is why overall {metricNameLabel} can look
                  strong while “{minority.classLabel}” recall is weak.
                </p>
              )}
            </div>
          )}
          {report.limitations.length > 0 && (
            <div className="card card-pad">
              <div className="rr-card-title">Known limitations</div>
              <div className="rr-card-note">
                {report.limitations.map((l, i) => (
                  <div key={i}>· {l}</div>
                ))}
              </div>
            </div>
          )}
          {report.warnings.length > 0 && (
            <div className="card card-pad">
              <div className="rr-card-title">Notes</div>
              <div className="rr-card-note">
                {report.warnings.map((w, i) => (
                  <div key={i} className="row" style={{ gap: 6 }}>
                    <Icon name="info" size={13} /> {w}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* -------------------------------------------------------------- q5 --- */}
      <section className="rr-section">
        <SectionHeader id="q5" number="05" title={copy.q5.title} intro={q5Intro} />
        {attention && attention.features.length > 0 ? (
          <FeatureAttention runId={run.id} attention={attention} tier={tier} />
        ) : (
          <div className="card card-pad">
            {report.featureRanking && report.featureRanking.length > 0 ? (
              <>
                <FeatureBars ranking={report.featureRanking} />
                <div className="muted small rr-featurebars-caption">
                  Influence on predictions (information gain), most to least.
                </div>
              </>
            ) : (
              <p className="muted">
                {winnerCard?.features.answer ??
                  "Feature ranking is not available for this run."}
              </p>
            )}
            {curveRead && <p className="rr-verdict-line">{curveRead}</p>}
          </div>
        )}
      </section>

      {/* -------------------------------------------------------------- q6 --- */}
      <section className="rr-section">
        <SectionHeader id="q6" number="06" title={copy.q6.title} intro={copy.q6.intro} />
        <div className="rr-fit-grid">
          <div className="card card-pad">
            <div className="rr-fit-eyebrow good">Good fit when</div>
            <p className="rr-card-note">
              {winnerCard?.usefulness.answer ??
                "The review above matches the mistakes you can live with."}
            </p>
          </div>
          <div className="card card-pad">
            <div className="rr-fit-eyebrow bad">Not yet, if</div>
            <p className="rr-card-note">
              {minority
                ? `Catching “${minority.classLabel}” is the whole point (it finds only ${Math.round(minority.recall * 100)}%).`
                : "The known limitations above conflict with how you plan to use it."}
            </p>
          </div>
        </div>
        {showInt && minority && (
          <div className="card card-pad rr-indent rr-recall-card">
            <div className="rr-card-title">
              If you need more “{minority.classLabel}” recall
            </div>
            <p className="rr-card-note">
              Ask for a recall-weighted metric (F1) in Setup — it trades a little{" "}
              {metricNameLabel} for catching more of the rare class.
            </p>
          </div>
        )}
        {/* ChatPills, not ModalSuggest: `.modal-suggest` is a modal-FOOTER treatment
            (full-bleed sunken band, top rule, 24px side padding) meant to sit flush
            against a modal's edges. Here it renders mid-page, where that band read as
            a stray grey slab. ChatPills is the same affordance the user already met on
            Explore and Domain, and it seeds the composer through the same
            `useUiStore.seedComposer` — via useSeedChatFromModal, which also wiggles the
            composer and, only inside an ExploreModal, docks it. There is no modal here,
            so the net behaviour is seed + wiggle. `render={renderInlineCode}` is dropped
            because these prompts are JS template literals with no backtick markup. */}
        <div className="rr-indent rr-suggest">
          <ChatPills questions={prompts} />
        </div>
      </section>

      {/* ---------------------------------------------------------- footer --- */}
      <div className="rr-footer">
        <span className="muted small">
          The model is frozen and ready to use on new rows.
        </span>
        <button className="btn btn-primary rr-cta" onClick={onAdvancePredict}>
          <Icon name="sparkle" size={16} /> Test it Out!
        </button>
      </div>
    </div>
  );
}

/** Stacked class-share bar with a small legend (classification only). */
function ClassBalanceBar({ distribution }: { distribution: Record<string, number> }) {
  const entries = Object.entries(distribution);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  if (total === 0) return null;
  // Majority first so the bar reads large → small.
  const sorted = entries.slice().sort((a, b) => b[1] - a[1]);
  return (
    <>
      <div className="rr-balance-bar">
        {sorted.map(([label, n], i) => (
          <div
            key={label}
            className={"rr-balance-seg seg-" + (i % 6)}
            style={{ width: `${(n / total) * 100}%` }}
            title={`${label} · ${Math.round((n / total) * 100)}%`}
          />
        ))}
      </div>
      <div className="rr-balance-legend">
        {sorted.map(([label, n], i) => (
          <span key={label}>
            <span className={"rr-balance-swatch seg-" + (i % 6)} /> {label} ·{" "}
            {Math.round((n / total) * 100)}%
          </span>
        ))}
      </div>
    </>
  );
}
