/**
 * The five-stage workflow rail. Reads the current stage from the route and
 * maxStage from the workflow store; clicking an unlocked stage transitions to it
 * (emitting telemetry + syncing the server via useStageTransition). Stages
 * beyond maxStage are disabled. Clicking the current stage is a no-op. A stage
 * is complete once the user has moved past it — except the last one, which has
 * no "past" and counts as complete on arrival.
 *
 * Restyled to the design system's ProgressRail grammar: full pills (the kit's
 * one sanctioned exception to the 12px radius maximum), `→` separators in
 * scale-tick grey, completed steps confirm-soft with a green border, the
 * current step filled ink with white text.
 *
 * The kit's own ProgressRail renders <span>s with no disabled state. This keeps
 * the app's behaviour instead — real <button>s, 1-indexed stages, maxStage
 * gating — because that is interaction, not style. Only the appearance changed.
 *
 * Renders inside AppShell's DsScope, so the DS tokens below resolve.
 */
import { useLocation } from "react-router-dom";

import { STAGES, stageFromPath } from "@/app/stages";
import { useStageTransition } from "@/features/workflow/useStageTransition";
import { useWorkflowStore } from "@/store/workflowStore";

import { Icon } from "./Icon";

export function WorkflowRail() {
  const location = useLocation();
  const stage = stageFromPath(location.pathname);
  const maxStage = useWorkflowStore((s) => s.maxStage);
  const goToStage = useStageTransition();

  return (
    <nav
      aria-label="Workflow stages"
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "var(--space-2)",
        padding: "14px 24px",
        borderBottom: "1px solid var(--line)",
        background: "var(--paper)",
        fontSize: "var(--text-hint-size)",
        flexShrink: 0,
      }}
    >
      {STAGES.map((s, i) => {
        // The last stage has nothing after it, so `num < maxStage` can never fire —
        // it counts as complete as soon as the user reaches it.
        const isLast = s.num === STAGES.length;
        const complete = isLast ? s.num <= maxStage : s.num < maxStage;
        const active = s.num === stage;
        const disabled = s.num > maxStage;
        return (
          <span key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)" }}>
            {i > 0 && <span style={{ color: "var(--scale-tick)" }}>&rarr;</span>}
            <button
              type="button"
              /* The rail-item/active/complete classes are kept as state markers:
                 WorkflowRail.test.tsx queries them to assert lock and progress
                 logic. Appearance comes from the inline DS tokens below, not
                 from these names — the legacy .rail-* rules would only apply
                 outside the wrapper, where this component no longer renders. */
              className={"rail-item " + (active ? "active " : "") + (complete ? "complete" : "")}
              aria-current={active ? "step" : undefined}
              onClick={() => {
                if (disabled || active) return;
                goToStage(s.num);
              }}
              disabled={disabled}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "7px",
                padding: "5px 12px",
                borderRadius: "var(--radius-pill)",
                border: `1px solid ${
                  complete ? "var(--confirm)" : active ? "var(--ink)" : "var(--line)"
                }`,
                background: complete
                  ? "var(--confirm-soft)"
                  : active
                    ? "var(--ink)"
                    : "var(--paper)",
                color: complete
                  ? "var(--confirm)"
                  : active
                    ? "var(--paper)"
                    : "var(--ink-muted)",
                font: "inherit",
                fontWeight: active ? "var(--weight-semibold)" : "var(--weight-regular)",
                whiteSpace: "nowrap",
                cursor: disabled || active ? "default" : "pointer",
                opacity: disabled ? 0.45 : 1,
                transition: "background var(--transition), border-color var(--transition)",
              }}
            >
              {complete && <Icon name="check" size={11} />}
              <span>{s.short}</span>
            </button>
          </span>
        );
      })}
    </nav>
  );
}
