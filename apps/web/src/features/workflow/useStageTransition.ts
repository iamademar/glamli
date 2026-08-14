/**
 * Stage-transition orchestration. Wraps the prototype's `reachStage(n);
 * navigate(path)` with: (1) telemetry (stage.left + stage.entered, or
 * stage.backtracked + stage.entered for backward moves), and (2) a
 * fire-and-forget `PATCH .../stage` so the server's current_stage tracks
 * forward progress (enabling resume). The UI never blocks on the server — the
 * client is the demo authority — and a 409 (illegal/raced move) is swallowed.
 */
import { useCallback } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { setStage as apiSetStage } from "@/api/sessions";
import { pathForStage, STAGES, stageFromPath } from "@/app/stages";
import { emit } from "@/lib/telemetryClient";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

function stageKeyOf(num: number): string {
  return STAGES[num - 1]?.key ?? "upload";
}

export function useStageTransition() {
  const location = useLocation();
  const navigate = useNavigate();
  const { projectId } = useParams();
  const reachStage = useWorkflowStore((s) => s.reachStage);

  return useCallback(
    (targetStage: number) => {
      const fromStage = stageFromPath(location.pathname);
      const fromKey = stageKeyOf(fromStage);
      const toKey = stageKeyOf(targetStage);
      const backward = targetStage < fromStage;

      // Telemetry: leaving the current stage, entering the target.
      emit(backward ? "stage.backtracked" : "stage.left", { from: fromKey, to: toKey }, { stage: fromKey });
      emit("stage.entered", { from: fromKey }, { stage: toKey });

      // Record progress on the server (optimistic; never blocks the UI).
      const sessionId = useSessionStore.getState().studySessionId;
      if (sessionId) {
        void apiSetStage(sessionId, toKey).catch(() => {
          // 409 (illegal/raced) or network error — client stays the demo authority.
        });
      }

      reachStage(targetStage);
      navigate(pathForStage(projectId as string, targetStage));
    },
    [location.pathname, navigate, projectId, reachStage],
  );
}
