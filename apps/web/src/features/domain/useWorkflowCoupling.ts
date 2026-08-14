/**
 * Target ↔ taskType coupling effects, ported from app-core.jsx. Auto-defaults the
 * target when the schema changes, auto-detects the task type on first parsed
 * schema, and clears the target when clustering / a non-numeric regression target
 * is selected. Mounted by DomainStage.
 */
import { useEffect } from "react";

import { defaultTargetKey, defaultTaskType } from "@/mocks/infer";
import { useSchema } from "@/store/useSchema";
import { useWorkflowStore } from "@/store/workflowStore";

export function useWorkflowCoupling() {
  const schema = useSchema();
  const targetCol = useWorkflowStore((s) => s.targetCol);
  const taskType = useWorkflowStore((s) => s.taskType);
  const setTargetCol = useWorkflowStore((s) => s.setTargetCol);
  const setTaskType = useWorkflowStore((s) => s.setTaskType);

  // Auto-default the target column when the schema changes.
  useEffect(() => {
    if (schema.parsedCount === 0) {
      if (targetCol !== null) setTargetCol(null);
      return;
    }
    if (taskType === "clustering") return;
    const flatKeys = new Set([
      ...schema.sharedColumns.map((c) => "shared:" + c.name),
      ...schema.groups.flatMap((g) => g.columns.map((c) => g.fileId + ":" + c.name)),
    ]);
    if (!targetCol || !flatKeys.has(targetCol)) {
      const mode =
        taskType === "regression"
          ? "regression"
          : taskType === "classification"
            ? "classification"
            : undefined;
      setTargetCol(defaultTargetKey(schema, mode));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema, taskType]);

  // Auto-detect the task type on first parsed schema (then sticky).
  useEffect(() => {
    if (schema.parsedCount === 0) {
      if (taskType !== null) setTaskType(null);
      return;
    }
    if (taskType === null) {
      const guess = defaultTaskType(schema);
      if (guess) setTaskType(guess);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema]);

  // Couple taskType → targetCol.
  useEffect(() => {
    if (!targetCol) return;
    if (taskType === "clustering") {
      setTargetCol(null);
      return;
    }
    const colName = targetCol.slice(targetCol.indexOf(":") + 1);
    const flat = [...schema.sharedColumns, ...schema.groups.flatMap((g) => g.columns)];
    const t = flat.find((c) => c.name === colName);
    // Clear a target the new task type can no longer use (mirrors the DomainStage
    // dropdown filter): regression needs numeric, classification needs nominal.
    if (taskType === "regression") {
      if (t && t.type !== "numeric") setTargetCol(null);
    } else if (taskType === "classification") {
      if (t && t.wekaType !== "nominal") setTargetCol(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskType, schema]);
}
