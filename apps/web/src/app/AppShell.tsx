/**
 * The shared application shell: the topbar + the two-column layout (assistant
 * panel | main panel with the workflow rail and the routed stage body via
 * <Outlet/>).
 *
 * Stages read their data from the Zustand stores directly, so the shell only
 * lays out the chrome and the rail; it does not thread props into each stage.
 *
 * Migrated to the Glamli design system alongside /upload. The layout is now
 * inline rather than the global .app-shell/.panel classes, because those are
 * defined in the legacy stylesheet and carry its cream palette.
 *
 * ONE EXCEPTION: <main> still carries className="panel". Not for styling — its paint
 * is neutralized inline — but because point-and-ask and the chat's screen capture both
 * locate the panel with `main.panel` (MAIN_PANEL_SELECTOR). Removing it here is what
 * broke both; AppShell.askContract.test.tsx now holds this file to that contract.
 *
 * The grid is kept at 520px (440px ≤1280px) with the assistant on the LEFT — the kit puts a
 * 340px panel on the right, but moving it is a layout change, not a restyle,
 * and the composer is tuned to this width.
 *
 * Known seam: the four un-migrated stages (Domain, Setup, Run, Predict) render
 * legacy cream content inside this DS chrome until each is migrated. Accepted
 * deliberately — see the migration plan.
 *
 * The fixed-viewport contract still holds: #root is height:100vh/overflow:hidden
 * and each panel scrolls internally, so the composer and rail stay pinned.
 */
import { Link, Outlet, useLocation } from "react-router-dom";

import { ChatPanel } from "@/features/assistant/ChatPanel";
import { useStageTranscript } from "@/features/assistant/useStageTranscript";
import { useLogout } from "@/features/auth/useLogout";
import { topbarSubtitle } from "@/mocks/preview";
import { useWorkflowStore } from "@/store/workflowStore";
import { Button, DsScope } from "@/ds";

import { WorkflowRail } from "@/components/WorkflowRail";

export function AppShell() {
  const location = useLocation();
  const logout = useLogout();
  const files = useWorkflowStore((s) => s.files);
  const topbarLabel = topbarSubtitle(files);
  // Keep the chat panel in sync with the persisted transcript on each stage entry
  // (so a seeded stage welcome shows on navigation, not just on a full boot).
  useStageTranscript();
  // The Explore subview uses the wider workflow body. (Setup used to as well, but its
  // redesign lays out inside the standard body via its own two-column split.)
  // Matched on the trailing segment: the route is /projects/:projectId/upload/explore,
  // so the original `startsWith("/upload/explore")` never fired and Explore was
  // silently capped at the narrow 760px measure. Its tile and column grids are
  // `auto-fit`/`auto-fill`, so the cap changed how many columns they laid out.
  //
  // Domain joins it for the same reason. Its `.dom-split` is `1fr + 340px`, so the
  // 760px cap left the main column at 402px — and identically so at every desktop
  // width, because the rail's `max-width:1180px` collapse keys off the VIEWPORT, not
  // the container, and therefore never fires here. Uncapping takes it to ~586px,
  // which its preview tables, chip grids and bin previews need.
  //
  // Setup has the same shape (`.setup-split` is `1fr + 360px`, same viewport-keyed
  // breakpoint) and the worst symptom of the three: the main column sat at 334px,
  // NARROWER than the 360px rail summarising it. Uncapping takes it to ~566px.
  //
  // Run is the fourth. It has no rail, but its grids assume ~1000px: the feature
  // attention row is `140px 1fr 56px 110px 64px 20px`, so the 760px cap squeezed
  // the plain-language description column to 258px. Its own breakpoints (700px,
  // 620px) key off the viewport too, so they never fire on desktop either.
  // Uncapping takes that column to ~442px.
  //
  // Predict is the fifth, and the only one NOT uncapped for a squeezed-grid reason —
  // it has no rail and its sheet scrolls horizontally by design (17 columns is a
  // 3096px table at any page width, so uncapping shows one more column, not all of
  // them). It is here so the last stage matches the four before it: the sheet and
  // result cards go 712px -> 944px. Safe because Predict already carries its own
  // internal measures from when a 340px rail was removed — `.predict-conf` stays
  // pinned at 520px so the confidence bar never reads as a progress indicator, and
  // `.predict-panel` holds a 78ch measure on the evidence prose.
  const wide =
    location.pathname.endsWith("/upload/explore") ||
    location.pathname.endsWith("/domain") ||
    location.pathname.endsWith("/setup") ||
    location.pathname.endsWith("/run") ||
    location.pathname.endsWith("/predict");

  const onLogout = () => {
    if (!window.confirm("Log out?")) return;
    // The project's session stays active server-side — opening the project
    // again resumes it. Logout only revokes the auth session + clears client state.
    logout();
  };

  return (
    <DsScope
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        justifyContent: "flex-start",
        padding: 0,
        overflow: "hidden",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-3)",
          padding: "12px 24px",
          borderBottom: "1px solid var(--line)",
          background: "var(--paper)",
          flexShrink: 0,
        }}
      >
        <span
          style={{
            fontWeight: "var(--weight-bold)",
            fontSize: "var(--text-section)",
            letterSpacing: "var(--tracking-heading)",
          }}
        >
          GLAMLI
        </span>
        {topbarLabel && (
          <span style={{ fontSize: "var(--text-hint-size)", color: "var(--ink-faint)" }}>
            · building{" "}
            <span style={{ fontFamily: "var(--font-data)" }}>{topbarLabel}</span>
          </span>
        )}
        <div
          style={{
            marginLeft: "auto",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-2)",
          }}
        >
          {/* A Link, styled as a quiet Button — Button's `as="a"` renders a bare
              <a> without router wiring, so the Link owns the element instead. */}
          <Link
            to="/dashboard"
            style={{
              display: "inline-flex",
              alignItems: "center",
              minHeight: 32,
              padding: "6px 12px",
              borderRadius: "var(--radius-sm)",
              fontSize: "var(--text-hint-size)",
              fontWeight: "var(--weight-semibold)",
              color: "var(--ink-muted)",
              textDecoration: "none",
            }}
          >
            Dashboard
          </Link>
          <Button type="button" variant="quiet" size="sm" onClick={onLogout}>
            Log out
          </Button>
        </div>
      </header>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: "var(--shell-aside) 1fr",
          gridTemplateRows: "minmax(0, 1fr)",
          overflow: "hidden",
        }}
      >
        <ChatPanel />
        {/* `className="panel"` is a QUERIED CONTRACT, not styling — see
            MAIN_PANEL_SELECTOR in features/assistant/screenContext.ts. Point-and-ask
            (useAskMode) and the chat's screen capture (captureScreenContext) both find
            this element with `main.panel`, and both fail silently without it. Dropping it
            in the DS migration killed both.

            The legacy `.panel` rule (styles.css:115) still applies, so its paint is
            neutralized here: `background` and every layout property below already
            override it inline, and `border-right: 1px solid var(--border)` — cream, since
            ds.css never redefines --border — is overridden by `borderRight: "none"`.
            Net visual delta from carrying the class: zero. */}
        <main
          className="panel"
          style={{
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
            height: "100%",
            overflow: "hidden",
            background: "var(--canvas)",
            borderRight: "none",
          }}
        >
          <WorkflowRail />
          <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
            <div
              style={{
                maxWidth: wide ? "none" : 760,
                margin: wide ? undefined : "0 auto",
                padding: "var(--space-6) var(--space-5) var(--space-8)",
              }}
            >
              <Outlet />
            </div>
          </div>
        </main>
      </div>
    </DsScope>
  );
}
