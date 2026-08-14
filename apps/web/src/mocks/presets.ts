/**
 * Demo-state presets, ported verbatim from data.jsx, to jump the Upload/Domain
 * flow to a known state. Dev-only helper state (no UI currently mounts them).
 */
import type { MergeResult, ParsedFile } from "@/api/types";

import { migrateInitialAssumptions, makeFile } from "./schema";

export interface DemoState {
  files: ParsedFile[];
  merges: MergeResult[];
  assumptions: Record<string, string[]>;
  stage: number;
  maxStage: number;
  mergeRevision: number;
  mergeRevisionAtDomainEntry: number;
}

export function buildDemoState(name: string): DemoState {
  const f = (fixture: string, opts?: { id?: string; status?: ParsedFile["status"] }) =>
    makeFile(fixture, opts);

  if (name === "reset" || name === "upload_empty") {
    return {
      files: [],
      merges: [],
      assumptions: {},
      stage: 1,
      maxStage: 1,
      mergeRevision: 0,
      mergeRevisionAtDomainEntry: 0,
    };
  }

  if (name === "upload_one") {
    const f1 = f("customer_churn", { id: "f1" });
    return {
      files: [f1],
      merges: [],
      assumptions: migrateInitialAssumptions(f1),
      stage: 1,
      maxStage: 1,
      mergeRevision: 1,
      mergeRevisionAtDomainEntry: 0,
    };
  }

  return buildDemoState("reset");
}

export const UPLOAD_PRESETS: { value: string; label: string }[] = [
  { value: "upload_empty", label: "A · empty" },
  { value: "upload_one", label: "B · one file" },
];
