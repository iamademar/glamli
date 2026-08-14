/**
 * Thin hook exposing the telemetry emitter to components, with the current
 * route's stage attached by default so callers don't repeat it.
 */
import { useCallback } from "react";
import { useLocation } from "react-router-dom";

import type { EventName } from "@glamli/study-events";

import { STAGES, stageFromPath } from "@/app/stages";
import { emit } from "@/lib/telemetryClient";

export function useTelemetry() {
  const location = useLocation();
  const stageKey = STAGES[stageFromPath(location.pathname) - 1]?.key ?? null;

  const track = useCallback(
    (name: EventName, payload: Record<string, unknown> = {}, stage: string | null = stageKey) => {
      emit(name, payload, { stage });
    },
    [stageKey],
  );

  return { track };
}
