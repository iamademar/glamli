/**
 * Public landing page. The one page anyone can see without an account: what
 * GLAMLI is, a live taste of its central claim, and how the system is built.
 *
 * Implements the design at Claude Design project
 * 84ed3185-9ff5-4062-a427-a18bb975ee8b, file "Glamli Landing Page.dc.html".
 * Copy and content live in ./landingData.ts; this file is structure only.
 *
 * Styling rules that are not optional here:
 *   - No `className` anywhere inside <DsScope>. --border-strong and --danger
 *     exist in both the legacy global sheet and the DS with different values,
 *     so a global class silently picks up DS colours. See ds/DsScope.tsx.
 *   - The DS ships one light palette, so this page ignores the app's dark
 *     toggle. Intended, same as WelcomeAnonymous.
 *
 * The DsScope override is load-bearing: #root is `height:100vh; overflow:hidden`
 * and DsScope's default shell centres its child and scrolls internally. A long
 * marketing page needs the wrapper to be a plain block that scrolls, otherwise
 * the page is clipped at the fold and the sticky nav has nothing to stick to.
 */
import { type CSSProperties, type ReactNode, useState } from "react";

import { useMe } from "@/app/RequireAuth";
import { Button, DsScope, TierToggle } from "@/ds";
import { FigureLightbox } from "./FigureLightbox";
import "./homeMotion.css";
import {
  type ArchitectureFigure,
  DATASETS,
  DATASET_ORDER,
  FIGURES,
  GLOSSARY,
  LINKS,
  REGISTERS,
  REGISTER_COPY,
  type DatasetKey,
  type Register,
  type RegisterSegment,
  TECH_CHIPS,
} from "./landingData";

/* ---- shared layout ---------------------------------------------------- */

/** Scrolls itself; see the DsScope note in the file header. */
const pageShell: CSSProperties = {
  display: "block",
  height: "100%",
  overflow: "auto",
  padding: 0,
  background: "var(--canvas)",
};

/** Every band shares one measure and gutter. */
const band: CSSProperties = {
  maxWidth: "var(--page-max)",
  margin: "0 auto",
  padding: "56px 24px",
};

const sectionRule: CSSProperties = { borderTop: "1px solid var(--line)" };

/** Two columns that collapse to one below roughly 640px, without a media query. */
function autoColumns(min: number, gap: string): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`,
    gap,
  };
}

const headingBase: CSSProperties = {
  fontWeight: "var(--weight-bold)",
  lineHeight: "var(--leading-tight)",
  letterSpacing: "var(--tracking-heading)",
};

const kickerStyle: CSSProperties = {
  margin: 0,
  fontSize: "var(--text-kicker)",
  fontWeight: "var(--weight-bold)",
  letterSpacing: "var(--tracking-kicker)",
  textTransform: "uppercase",
  color: "var(--action)",
};

const navLink: CSSProperties = {
  fontSize: "var(--text-support-size)",
  color: "var(--ink-muted)",
  textDecoration: "none",
};

const monoChip: CSSProperties = {
  fontFamily: "var(--font-data)",
  fontSize: "0.87em",
  background: "var(--paper-sunken)",
  border: "1px solid var(--line)",
  borderRadius: "4px",
  padding: "1px 5px",
};

/* ---- small building blocks -------------------------------------------- */

/** The uppercase section label. Uppercase is reserved for exactly this. */
function Kicker({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <p
      style={{
        ...kickerStyle,
        ...(mono ? { fontFamily: "var(--font-data)" } : null),
      }}
    >
      {children}
    </p>
  );
}

/** Three dots and a URL — the browser frame around the two preview panels. */
function BrowserChrome({ url, trailing }: { url: string; trailing?: string }) {
  const dot: CSSProperties = {
    width: 10,
    height: 10,
    borderRadius: "50%",
    background: "var(--line-strong)",
  };
  const meta: CSSProperties = {
    fontFamily: "var(--font-data)",
    fontSize: "var(--text-micro)",
    color: "var(--ink-faint)",
  };
  return (
    <div
      style={{
        height: 42,
        padding: "0 14px",
        display: "grid",
        gridTemplateColumns: trailing ? "90px 1fr 90px" : "auto 1fr",
        alignItems: "center",
        gap: 8,
        borderBottom: "1px solid var(--line)",
        background: trailing ? "var(--paper-sunken)" : undefined,
      }}
    >
      <span style={{ display: "flex", gap: 8 }} aria-hidden="true">
        <i style={dot} />
        <i style={dot} />
        <i style={dot} />
      </span>
      <span
        style={{
          ...meta,
          textAlign: trailing ? "center" : "left",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {url}
      </span>
      {trailing ? (
        <span style={{ ...meta, justifySelf: "end" }}>{trailing}</span>
      ) : null}
    </div>
  );
}

/**
 * Renders a run of segments, dashed-underlining the phrases the design marks
 * and setting code-set spans in the data face.
 */
function Segments({
  segments,
  rule,
}: {
  segments: readonly RegisterSegment[];
  rule: string;
}) {
  return (
    <>
      {segments.map((seg, i) => {
        if (!seg.underline && !seg.mono) return <span key={i}>{seg.text}</span>;
        return (
          <span
            key={i}
            style={{
              ...(seg.mono
                ? {
                    fontFamily: "var(--font-data)",
                    fontSize: "0.92em",
                    background: "var(--action-soft)",
                    padding: "1px 5px",
                    borderRadius: "var(--radius-xs)",
                  }
                : null),
              ...(seg.underline
                ? { borderBottom: `1.5px dashed ${rule}` }
                : null),
            }}
          >
            {seg.text}
          </span>
        );
      })}
    </>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        fontFamily: "var(--font-data)",
        fontSize: "12.5px",
        background: "var(--paper)",
        border: "1px solid var(--line)",
        borderRadius: "var(--radius-xs)",
        padding: "5px 10px",
        color: "var(--ink-muted)",
      }}
    >
      {children}
    </span>
  );
}

/* ---- page ------------------------------------------------------------- */

export function HomePage() {
  const me = useMe();
  const [register, setRegister] = useState<Register>("Beginner");
  const [datasetKey, setDatasetKey] = useState<DatasetKey>("classification");
  /** The figure being viewed full-screen, or null when the page is at rest. */
  const [openFigure, setOpenFigure] = useState<ArchitectureFigure | null>(null);

  /**
   * The design points every call to action at `/demo`, which this app does not
   * have. Reuse the doors that exist: a signed-in participant goes to their
   * projects, everyone else to the anonymous start form. `/welcome` starts a
   * session without an account, so the "no signup" promise in the hero holds.
   */
  const demoHref = me.data ? "/dashboard" : "/welcome";
  const dataset = DATASETS[datasetKey];

  return (
    <DsScope style={pageShell}>
      <nav
        style={{
          position: "sticky",
          top: 0,
          zIndex: 10,
          background: "rgba(244, 246, 247, .92)",
          backdropFilter: "blur(10px)",
          borderBottom: "1px solid var(--line)",
        }}
      >
        <div
          style={{
            maxWidth: "var(--page-max)",
            margin: "0 auto",
            padding: "0 24px",
            height: 60,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 24,
          }}
        >
          <a
            href="#top"
            style={{
              fontWeight: "var(--weight-bold)",
              fontSize: 19,
              // Set in caps, so no negative tracking: --tracking-heading is tuned
              // for lowercase and pinches capitals together.
              letterSpacing: "0",
              color: "var(--ink)",
              textDecoration: "none",
            }}
          >
            GLAMLI
          </a>
          <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
            <a href="#try" style={navLink}>
              Try it
            </a>
            <a href="#built" style={navLink}>
              How it&apos;s built
            </a>
            {/* The only nav item that leaves the site — the other two jump
                within the page. Opens in a new tab so a reader exploring the
                demo does not lose their place. */}
            <a
              href={LINKS.cv}
              target="_blank"
              rel="noopener noreferrer"
              style={navLink}
            >
              About me
            </a>
            <Button as="a" href={demoHref} size="sm">
              Launch demo
            </Button>
          </div>
        </div>
      </nav>

      {/* ---- hero ---- */}
      <header id="top" style={{ ...band, padding: "64px 24px 0" }}>
        <div style={{ ...autoColumns(300, "56px"), alignItems: "center" }}>
          <div>
            <p style={{ ...kickerStyle, margin: "0 0 14px" }}>
              Guided LLM-Augmented Machine Learning Interface
            </p>
            <h1
              style={{
                ...headingBase,
                margin: 0,
                fontSize: "clamp(30px, 3.6vw, 44px)",
              }}
            >
              Machine learning, explained as you go.
            </h1>
            <p
              style={{
                margin: "18px 0 24px",
                fontSize: 18,
                color: "var(--ink-muted)",
                maxWidth: "44ch",
              }}
            >
              GLAMLI walks non-experts through training and evaluating real
              models, in language they already speak. Try it below, no signup.
            </p>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 12,
              }}
            >
              <Button as="a" href={demoHref} size="lg">
                Launch demo — no signup
              </Button>
              <Button as="a" href="#built" variant="secondary" size="lg">
                Read how it&apos;s built
              </Button>
            </div>
            <p
              style={{
                margin: "12px 0 0",
                fontSize: "var(--text-support-size)",
                color: "var(--ink-faint)",
              }}
            >
              Runs in your browser. Nothing to install.
            </p>
          </div>

          {/*
            A still frame of the app, mid-walkthrough.

            The 19MB screencast this poster used to open is not distributed with
            the open-source repo (it is a screen recording of a study build, and
            it dominated the repository's size). The poster stays because it is
            91KB and carries the hero on its own; without a video to open, it is
            a plain <img> rather than a button.
          */}
          <div
            style={{
              display: "block",
              position: "relative",
              width: "100%",
              background: "var(--paper)",
              border: "1px solid var(--line)",
              borderRadius: "var(--radius-md)",
              overflow: "hidden",
              boxShadow: "var(--shadow)",
            }}
          >
            <img
              src="/images/walkthrough-poster.874d1a5.jpg"
              alt="GLAMLI reviewing a prepared experiment, mid-walkthrough"
              style={{ display: "block", width: "100%", height: "auto" }}
            />
          </div>
        </div>

        {/* ---- the central claim, told three ways ---- */}
        <div
          style={{
            marginTop: 56,
            padding: "24px 0 48px",
            borderTop: "1px solid var(--line)",
            ...autoColumns(300, "32px 56px"),
            alignItems: "start",
          }}
        >
          <div style={{ maxWidth: "52ch" }}>
            <div
              style={{
                borderLeft: "3px solid var(--caution)",
                paddingLeft: 16,
              }}
            >
              {/*
               * All three variants occupy the same grid cell, so the block is
               * always as tall as the longest one and switching register never
               * reflows the page. They are 2 or 3 lines depending on register
               * AND container width — a fixed minHeight would be wrong at some
               * widths — so let the grid measure them.
               *
               * Only the active one is visible and only it is exposed to the
               * accessibility tree; the others are inert, so a screen reader
               * reads one claim rather than three contradictory ones. The
               * inactive pair carries no animation class — they are here purely
               * to hold the height.
               *
               * The visible copy is a SEPARATE element keyed on `register`, so
               * every switch genuinely unmounts and remounts it and the
               * entrance replays (see homeMotion.css — a deliberate,
               * page-scoped exception to the DS motion rule). Toggling a class
               * on a persistent element would not restart the animation, and
               * reusing the measuring copies as the visible one hits exactly
               * that: React keeps the element that was already mounted under
               * the same key.
               */}
              <div style={{ display: "grid" }}>
                {/* Measuring copies: never animated, never announced, never
                    painted. Their only job is to make the grid cell as tall as
                    the longest variant. */}
                {REGISTERS.map((tier) => (
                  <p
                    key={tier}
                    aria-hidden
                    style={{
                      gridArea: "1 / 1",
                      margin: 0,
                      fontSize: 18,
                      visibility: "hidden",
                    }}
                  >
                    <Segments
                      segments={REGISTER_COPY[tier]}
                      rule={
                        tier === "Expert" ? "var(--caution)" : "var(--action)"
                      }
                    />
                  </p>
                ))}

                {/* The copy the reader actually sees. */}
                <p
                  key={register}
                  className="glamli-home-panel"
                  style={{ gridArea: "1 / 1", margin: 0, fontSize: 18 }}
                >
                  <Segments
                    segments={REGISTER_COPY[register]}
                    rule={
                      register === "Expert" ? "var(--caution)" : "var(--action)"
                    }
                  />
                </p>
              </div>
            </div>
          </div>

          <div>
            <TierToggle
              tiers={REGISTERS}
              value={register}
              onChange={setRegister}
              label="Explanation register"
            />
            <p
              style={{
                margin: "12px 0 0",
                fontSize: "var(--text-hint-size)",
                color: "var(--ink-faint)",
                maxWidth: "44ch",
              }}
            >
              This example uses a bank marketing dataset where most customers
              did not subscribe to a term deposit. Switch between Beginner,
              Intermediate, and Expert to see how the same result is explained
              with different levels of detail, terminology, and assumed machine
              learning knowledge.
            </p>
          </div>
        </div>
      </header>

      {/* ---- try it ---- */}
      <section id="try" style={sectionRule}>
        <div style={band}>
          <Kicker mono>Live demo</Kicker>

          <div
            style={{
              ...autoColumns(320, "48px"),
              alignItems: "start",
              marginTop: 24,
            }}
          >
            <div>
              <h2
                style={{
                  ...headingBase,
                  margin: 0,
                  fontSize: "var(--text-page-title)",
                }}
              >
                Try it yourself
              </h2>
              <p
                style={{
                  margin: "18px 0 28px",
                  maxWidth: "44ch",
                  color: "var(--ink-muted)",
                }}
              >
                Try GLAMLI with three common machine-learning problems. Pick a
                task and explore how the workflow changes with the data.
              </p>

              <div style={{ borderTop: "1px solid var(--line-strong)" }}>
                {DATASET_ORDER.map((key) => {
                  const task = DATASETS[key];
                  const on = key === datasetKey;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setDatasetKey(key)}
                      style={{
                        appearance: "none",
                        width: "100%",
                        display: "grid",
                        gridTemplateColumns: "128px 1fr",
                        gap: 14,
                        textAlign: "left",
                        font: "inherit",
                        color: "inherit",
                        cursor: "pointer",
                        padding: "20px 14px 20px 12px",
                        border: 0,
                        borderBottom: "1px solid var(--line-strong)",
                        transition:
                          "background var(--transition), box-shadow var(--transition)",
                        background: on ? "var(--paper)" : "transparent",
                        boxShadow: on ? "inset 3px 0 0 var(--action)" : "none",
                      }}
                    >
                      <span
                        style={{
                          paddingTop: 3,
                          fontFamily: "var(--font-data)",
                          fontSize: "var(--text-hint-size)",
                          letterSpacing: ".03em",
                          textTransform: "uppercase",
                          color: on ? "var(--action)" : "var(--ink-faint)",
                        }}
                      >
                        {task.type}
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            marginBottom: 5,
                            fontSize: 16,
                            fontWeight: "var(--weight-bold)",
                          }}
                        >
                          {task.title}
                          <span
                            style={{
                              color: "var(--ink-faint)",
                              opacity: on ? 1 : 0,
                            }}
                          >
                            →
                          </span>
                        </span>
                        <span
                          style={{
                            display: "block",
                            maxWidth: "42ch",
                            fontSize: "var(--text-support-size)",
                            color: "var(--ink-muted)",
                          }}
                        >
                          {task.taskDescription}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <a
                href={demoHref}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 24,
                  fontSize: 15,
                  fontWeight: "var(--weight-semibold)",
                  color: "var(--action)",
                  textDecoration: "underline",
                  textUnderlineOffset: 3,
                }}
              >
                Launch the demo <span aria-hidden="true">→</span>
              </a>
            </div>

            {/* ---- dataset preview ---- */}
            <div
              style={{
                background: "var(--paper)",
                border: "1px solid var(--line)",
                borderRadius: "var(--radius-md)",
                overflow: "hidden",
                boxShadow: "var(--shadow)",
              }}
            >
              <BrowserChrome url="glamli.app / dataset" trailing="preview" />

              {/*
               * Keyed on the dataset so the card remounts and replays its
               * entrance on every task switch. The browser chrome bar above
               * stays outside this subtree — it is furniture, not content, and
               * should not re-animate.
               *
               * Every staggered child is a <div>: :nth-of-type counts per tag
               * name, so mixing a <div>, an <h3> and a <p> as siblings would
               * restart the ladder for each tag and land three items on the
               * same beat. The title block is wrapped for exactly that reason.
               */}
              <div
                key={datasetKey}
                className="glamli-home-panel"
                style={{ padding: "28px 30px 32px" }}
              >
                <div className="glamli-home-item">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 24,
                      marginBottom: 9,
                      fontFamily: "var(--font-data)",
                      fontSize: "var(--text-micro)",
                      fontWeight: "var(--weight-bold)",
                      letterSpacing: ".06em",
                      textTransform: "uppercase",
                      color: "var(--action)",
                    }}
                  >
                    <span>{dataset.type}</span>
                    <span>{dataset.source} dataset</span>
                  </div>
                  <h3 style={{ ...headingBase, margin: 0, fontSize: 25 }}>
                    {dataset.name}
                  </h3>
                  <p
                    style={{
                      margin: "10px 0 24px",
                      fontSize: "var(--text-support-size)",
                      color: "var(--ink-muted)",
                    }}
                  >
                    {dataset.description}
                  </p>
                </div>

                <div
                  className="glamli-home-item"
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    marginBottom: 26,
                  }}
                >
                  {dataset.meta.map((item) => (
                    <span
                      key={item}
                      style={{
                        padding: "6px 9px",
                        border: "1px solid var(--line)",
                        borderRadius: "var(--radius-xs)",
                        background: "var(--paper-sunken)",
                        fontFamily: "var(--font-data)",
                        fontSize: "var(--text-micro)",
                        color: "var(--ink-muted)",
                      }}
                    >
                      {item}
                    </span>
                  ))}
                </div>

                {/* The table reveals as one unit. Staggering each column row
                    would put a seven-beat ripple in the middle of a four-beat
                    card and make the whole thing feel slow. */}
                <div className="glamli-home-item">
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "135px 82px 1fr",
                      gap: 12,
                      paddingBottom: 10,
                      borderBottom: "1px solid var(--line-strong)",
                      fontFamily: "var(--font-data)",
                      fontSize: 10,
                      fontWeight: "var(--weight-bold)",
                      letterSpacing: ".08em",
                      textTransform: "uppercase",
                      color: "var(--ink-faint)",
                    }}
                  >
                    <span>Column</span>
                    <span>Type</span>
                    <span>What it means</span>
                  </div>

                  {dataset.columns.map((row) => (
                    <div
                      key={row.name}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "135px 82px 1fr",
                        gap: 12,
                        alignItems: "start",
                        padding: "13px 0",
                        borderBottom: "1px solid var(--line)",
                      }}
                    >
                      <span
                        style={{
                          fontFamily: "var(--font-data)",
                          fontSize: 12,
                          fontWeight: "var(--weight-medium)",
                          color: row.isTarget ? "var(--action)" : "var(--ink)",
                        }}
                      >
                        {row.name}
                        {row.isTarget ? (
                          <span
                            style={{
                              display: "inline-flex",
                              marginLeft: 5,
                              padding: "2px 5px",
                              borderRadius: 3,
                              background: "var(--action-soft)",
                              color: "var(--action)",
                              fontSize: 9,
                              fontWeight: "var(--weight-bold)",
                              textTransform: "uppercase",
                              verticalAlign: 1,
                            }}
                          >
                            target
                          </span>
                        ) : null}
                      </span>
                      <span
                        style={{
                          fontFamily: "var(--font-data)",
                          fontSize: "var(--text-micro)",
                          color: "var(--ink-faint)",
                        }}
                      >
                        {row.type}
                      </span>
                      <span
                        style={{
                          fontSize: 12,
                          lineHeight: 1.5,
                          color: "var(--ink-muted)",
                        }}
                      >
                        {row.description}
                      </span>
                    </div>
                  ))}
                </div>

                <div
                  className="glamli-home-item"
                  style={{
                    marginTop: 20,
                    padding: "13px 14px",
                    borderLeft: "2px solid var(--action)",
                    background: "var(--action-soft)",
                    fontSize: 12,
                    lineHeight: 1.55,
                    color: "var(--ink-muted)",
                  }}
                >
                  <strong style={{ color: "var(--ink)" }}>
                    {dataset.noteLead}
                  </strong>{" "}
                  {dataset.noteBody}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ---- how it's built ---- */}
      <section id="built" style={sectionRule}>
        <div style={band}>
          <h2
            style={{
              ...headingBase,
              margin: "0 0 8px",
              fontSize: "var(--text-page-title)",
            }}
          >
            How it&apos;s built
          </h2>
          <p
            style={{
              margin: "0 0 32px",
              color: "var(--ink-muted)",
              maxWidth: "56ch",
            }}
          >
            The long version is in the <a href={LINKS.repo}>repo</a> and the{" "}
            <a href={LINKS.writeUp}>write-up</a>.
          </p>

          {/* ---- architecture figures ---- */}
          {/* No leading rule: the kicker opens this block, the same way #try does.
              A borderTop here would read as a stray line under the heading. */}
          <div style={{ marginTop: 8 }}>
            <Kicker mono>Architecture figures</Kicker>
            <p
              style={{
                margin: "24px 0 32px",
                maxWidth: "68ch",
                color: "var(--ink-muted)",
              }}
            >
              Three diagrams cover the parts of the system that were hardest to
              get right: keeping the AI safely constrained, running it
              affordably in production, and making every result reproducible.
            </p>

            <div
              style={{
                background: "var(--paper)",
                border: "1px solid var(--line)",
                borderRadius: "var(--radius-md)",
                padding: "22px 24px",
                marginBottom: 48,
              }}
            >
              <h4
                style={{
                  margin: "0 0 14px",
                  fontSize: 12,
                  fontWeight: "var(--weight-semibold)",
                  letterSpacing: ".1em",
                  textTransform: "uppercase",
                  color: "var(--action)",
                }}
              >
                Four terms used throughout
              </h4>
              <div style={autoColumns(230, "16px 28px")}>
                {GLOSSARY.map((entry) => (
                  <div key={entry.term}>
                    <p
                      style={{
                        margin: "0 0 3px",
                        fontFamily: "var(--font-data)",
                        fontSize: "12.5px",
                        fontWeight: "var(--weight-medium)",
                        color: "var(--ink)",
                      }}
                    >
                      {entry.term}
                    </p>
                    <p
                      style={{
                        margin: 0,
                        fontSize: "var(--text-support-size)",
                        color: "var(--ink-muted)",
                        lineHeight: 1.55,
                      }}
                    >
                      {entry.body}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {FIGURES.map((fig) => (
              <figure key={fig.id} style={{ margin: "0 0 48px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    gap: "var(--space-4)",
                    margin: "0 0 9px",
                  }}
                >
                  <p
                    style={{
                      ...kickerStyle,
                      margin: 0,
                      fontFamily: "var(--font-data)",
                      fontSize: "var(--text-micro)",
                    }}
                  >
                    {fig.kicker}
                  </p>
                  {/* A clickable image with no affordance is undiscoverable. */}
                  <span
                    style={{
                      fontSize: "var(--text-hint-size)",
                      color: "var(--ink-faint)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    Click to enlarge
                  </span>
                </div>
                <h4
                  style={{
                    margin: "0 0 9px",
                    fontSize: 22,
                    fontWeight: "var(--weight-semibold)",
                    lineHeight: "var(--leading-tight)",
                    letterSpacing: "var(--tracking-heading)",
                  }}
                >
                  {fig.title}
                </h4>
                <p
                  style={{
                    margin: "0 0 18px",
                    maxWidth: "68ch",
                    color: "var(--ink-muted)",
                  }}
                >
                  {fig.intro}
                </p>
                <div
                  style={{
                    background: "var(--paper)",
                    border: "1px solid var(--line-strong)",
                    borderRadius: "var(--radius-md)",
                    padding: 10,
                    overflowX: "auto",
                  }}
                >
                  {/* A real button, not an onClick on the <img>: keyboard focus
                      and screen-reader semantics come free. Its label names the
                      action; the image keeps its own descriptive alt text. */}
                  <button
                    type="button"
                    aria-label={`Enlarge figure: ${fig.title}`}
                    onClick={() => setOpenFigure(fig)}
                    style={{
                      appearance: "none",
                      display: "block",
                      width: "100%",
                      padding: 0,
                      border: 0,
                      background: "none",
                      font: "inherit",
                      color: "inherit",
                      cursor: "zoom-in",
                    }}
                  >
                    <img
                      src={fig.src}
                      alt={fig.alt}
                      style={{
                        display: "block",
                        width: "100%",
                        minWidth: 760,
                        height: "auto",
                      }}
                    />
                  </button>
                </div>
                <ul
                  style={{
                    listStyle: "none",
                    padding: 0,
                    margin: "18px 0 0",
                    display: "grid",
                    gap: 10,
                    maxWidth: "68ch",
                  }}
                >
                  {fig.bullets.map((bullet) => (
                    <li
                      key={bullet.lead}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "6px 1fr",
                        gap: 11,
                        alignItems: "start",
                        color: "var(--ink-muted)",
                      }}
                    >
                      <i
                        aria-hidden="true"
                        style={{
                          width: 5,
                          height: 5,
                          marginTop: 9,
                          borderRadius: "50%",
                          background: "var(--action)",
                        }}
                      />
                      <span>
                        <strong
                          style={{
                            fontWeight: "var(--weight-semibold)",
                            color: "var(--ink)",
                          }}
                        >
                          {bullet.lead}
                        </strong>
                        {bullet.body.map((seg, i) =>
                          seg.mono ? (
                            <span key={i} style={monoChip}>
                              {seg.text}
                            </span>
                          ) : (
                            <span key={i}>{seg.text}</span>
                          ),
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                <figcaption
                  style={{
                    margin: "14px 0 0",
                    fontFamily: "var(--font-data)",
                    fontSize: "11.5px",
                    color: "var(--ink-faint)",
                    overflowWrap: "anywhere",
                  }}
                >
                  Source of truth: {fig.source}
                </figcaption>
              </figure>
            ))}

            <p
              style={{
                margin: 0,
                maxWidth: "68ch",
                fontSize: "var(--text-support-size)",
                color: "var(--ink-faint)",
              }}
            >
              Every label in these figures was checked against the source code
              rather than written from memory.
            </p>
          </div>

          <div
            style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 32 }}
          >
            {TECH_CHIPS.map((chip) => (
              <Chip key={chip}>{chip}</Chip>
            ))}
          </div>
        </div>
      </section>

      {/* ---- about ---- */}
      <footer id="about" style={sectionRule}>
        <div
          style={{
            ...band,
            padding: "32px 24px 48px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 18,
            flexWrap: "wrap",
          }}
        >
          {/* Two lines, not one wrapped one: the credential sits on its own row
              regardless of how much width the footer's link row leaves. */}
          <p
            style={{
              margin: 0,
              fontSize: "var(--text-support-size)",
              color: "var(--ink-faint)",
            }}
          >
            Built by{" "}
            <a
              href={LINKS.cv}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--action)" }}
            >
              Ademar
            </a>{" "}
            — AI/ML engineer.
            <br />
            Master of Artificial Intelligence, University of Waikato.
          </p>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 20,
              flexWrap: "wrap",
            }}
          >
            <a href={LINKS.repo} style={navLink}>
              Repo
            </a>
            <a href={LINKS.writeUp} style={navLink}>
              Write-up
            </a>
            <a href={LINKS.cv} style={navLink}>
              CV
            </a>
            <Button as="a" href={demoHref} variant="secondary" size="sm">
              Launch demo
            </Button>
          </div>
        </div>
      </footer>

      {openFigure ? (
        <FigureLightbox
          src={openFigure.src}
          alt={openFigure.alt}
          title={openFigure.title}
          onClose={() => setOpenFigure(null)}
        />
      ) : null}
    </DsScope>
  );
}
