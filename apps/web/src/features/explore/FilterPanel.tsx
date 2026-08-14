/**
 * Filter rows panel for the Data Preview tab: structured rule rows
 * (column / operator / value), a Match all-vs-any toggle, and an explicit
 * Apply. Rules are sent to the backend as data — the WEKA expression is
 * compiled server-side (mock fixtures evaluate the same semantics locally).
 */
import { useState } from "react";

import type { FilterMode, FilterOperator, FilterRule } from "@/api/datasets";
import type { Column } from "@/api/types";

interface OperatorOption {
  value: FilterOperator;
  label: string;
}

const NUMERIC_OPERATORS: OperatorOption[] = [
  { value: "eq", label: "equals" },
  { value: "neq", label: "does not equal" },
  { value: "gt", label: "greater than" },
  { value: "gte", label: "at least" },
  { value: "lt", label: "less than" },
  { value: "lte", label: "at most" },
  { value: "is_missing", label: "is missing" },
  { value: "not_missing", label: "is not missing" },
];

const CATEGORICAL_OPERATORS: OperatorOption[] = [
  { value: "is", label: "is" },
  { value: "is_not", label: "is not" },
  { value: "is_missing", label: "is missing" },
  { value: "not_missing", label: "is not missing" },
];

const NO_VALUE_OPERATORS: FilterOperator[] = ["is_missing", "not_missing"];

interface DraftRule {
  id: number;
  column: string;
  operator: FilterOperator;
  value: string;
}

let nextRuleId = 1;

function defaultRule(columns: Column[]): DraftRule {
  const first = columns[0];
  return {
    id: nextRuleId++,
    column: first?.name ?? "",
    operator: first?.type === "numeric" ? "gte" : "is",
    value: "",
  };
}

function operatorsFor(column: Column | undefined): OperatorOption[] {
  return column?.type === "numeric" ? NUMERIC_OPERATORS : CATEGORICAL_OPERATORS;
}

function needsValue(operator: FilterOperator): boolean {
  return !NO_VALUE_OPERATORS.includes(operator);
}

function ruleProblem(rule: DraftRule, column: Column | undefined): string | null {
  if (!column) return "pick a column";
  if (!needsValue(rule.operator)) return null;
  const value = rule.value.trim();
  if (!value) return "enter a value";
  if (value.includes("'")) return "values can't contain a single quote";
  if (column.type === "numeric" && !Number.isFinite(Number(value))) {
    return "enter a number";
  }
  return null;
}

export interface FilterPanelProps {
  columns: Column[];
  /** Per-column dropdown values for categorical/boolean columns. */
  valueOptions: Record<string, string[]>;
  /** A filter is currently applied (shows Clear all). */
  isActive: boolean;
  isFetching: boolean;
  onApply: (rules: FilterRule[], mode: FilterMode) => void;
  onClear: () => void;
}

export function FilterPanel({
  columns,
  valueOptions,
  isActive,
  isFetching,
  onApply,
  onClear,
}: FilterPanelProps) {
  const [rules, setRules] = useState<DraftRule[]>(() => [defaultRule(columns)]);
  const [mode, setMode] = useState<FilterMode>("all");

  const byName = new Map(columns.map((c) => [c.name, c]));
  const problems = rules.map((r) => ruleProblem(r, byName.get(r.column)));
  const canApply = rules.length > 0 && problems.every((p) => p === null) && !isFetching;

  const updateRule = (id: number, patch: Partial<DraftRule>): void => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const changeColumn = (id: number, name: string): void => {
    const column = byName.get(name);
    updateRule(id, {
      column: name,
      operator: column?.type === "numeric" ? "gte" : "is",
      value: "",
    });
  };

  const apply = (): void => {
    onApply(
      rules.map((r) => {
        const column = byName.get(r.column);
        if (!needsValue(r.operator)) {
          return { column: r.column, operator: r.operator };
        }
        const value = r.value.trim();
        return {
          column: r.column,
          operator: r.operator,
          value: column?.type === "numeric" ? Number(value) : value,
        };
      }),
      mode,
    );
  };

  const clearAll = (): void => {
    setRules([defaultRule(columns)]);
    setMode("all");
    onClear();
  };

  return (
    <section className="xp-flt-panel" aria-label="Filter rows">
      <div className="xp-flt-head">
        <span className="xp-flt-title">Filter rows</span>
        <span className="xp-flt-matchlabel">Match</span>
        <div className="view-toggle" role="group" aria-label="Match mode">
          <button
            type="button"
            className={mode === "all" ? "active" : ""}
            onClick={() => setMode("all")}
          >
            all rules
          </button>
          <button
            type="button"
            className={mode === "any" ? "active" : ""}
            onClick={() => setMode("any")}
          >
            any rule
          </button>
        </div>
        <span className="xp-flt-spacer" />
        {(isActive || rules.length > 1) && (
          <button type="button" className="link-button" onClick={clearAll}>
            Clear all
          </button>
        )}
      </div>

      {rules.map((rule) => {
        const column = byName.get(rule.column);
        const options = valueOptions[rule.column] ?? [];
        return (
          <div key={rule.id} className="xp-flt-rule">
            <span className="xp-cfg-select-wrap xp-flt-col">
              <select
                className="xp-cfg-select"
                aria-label="Column"
                value={rule.column}
                onChange={(e) => changeColumn(rule.id, e.target.value)}
              >
                {columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </span>
            <span className="xp-cfg-select-wrap xp-flt-op">
              <select
                className="xp-cfg-select"
                aria-label="Operator"
                value={rule.operator}
                onChange={(e) =>
                  updateRule(rule.id, {
                    operator: e.target.value as FilterOperator,
                    ...(needsValue(e.target.value as FilterOperator) ? {} : { value: "" }),
                  })
                }
              >
                {operatorsFor(column).map((op) => (
                  <option key={op.value} value={op.value}>
                    {op.label}
                  </option>
                ))}
              </select>
            </span>
            {needsValue(rule.operator) &&
              (column?.type !== "numeric" && options.length > 0 ? (
                <span className="xp-cfg-select-wrap xp-flt-val">
                  <select
                    className="xp-cfg-select"
                    aria-label="Value"
                    value={rule.value}
                    onChange={(e) => updateRule(rule.id, { value: e.target.value })}
                  >
                    <option value="">value…</option>
                    {options.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </span>
              ) : (
                <input
                  className="xp-cfg-input xp-flt-val"
                  type={column?.type === "numeric" ? "number" : "text"}
                  aria-label="Value"
                  placeholder="value"
                  value={rule.value}
                  onChange={(e) => updateRule(rule.id, { value: e.target.value })}
                />
              ))}
            <button
              type="button"
              className="xp-wsd-step-del"
              aria-label="Remove rule"
              onClick={() => setRules((prev) => prev.filter((r) => r.id !== rule.id))}
            >
              ✕
            </button>
          </div>
        );
      })}

      <div className="xp-flt-actions">
        <button
          type="button"
          className="btn btn-sm"
          disabled={rules.length >= 10}
          onClick={() => setRules((prev) => [...prev, defaultRule(columns)])}
        >
          + Add rule
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!canApply}
          onClick={apply}
        >
          {isFetching ? "Filtering…" : "Apply filter"}
        </button>
        <span className="xp-flt-hint">
          {"Missing values don't match comparison rules — use “is missing” to include them."}
        </span>
      </div>
    </section>
  );
}
