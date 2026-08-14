/**
 * Unit tests for buildInputGroups — pure function, no React.
 *
 * Focuses on which columns count as model inputs. The target has always been dropped;
 * `excludedKeys` (the columns the user removed on Domain) must be dropped the same way,
 * in BOTH the grouped branch and the sharedColumns fallback, so the rendered chips always
 * match the "N inputs" count beside them.
 */
import { describe, expect, it } from "vitest";

import type { MergedSchema, ParsedFile } from "@/api/types";
import { buildInputGroups } from "@/features/setup/columns";

// Grouped schema: one source file, keys are `fileId:name` — the same scheme Domain uses.
const grouped = {
  rows: 3,
  cols: 3,
  parsedCount: 1,
  sharedColumns: [],
  joinKeys: [],
  groups: [
    {
      fileId: "f1",
      name: "customers.csv",
      columns: [
        { name: "customer_id", type: "categorical" },
        { name: "tenure", type: "numeric" },
        { name: "churned", type: "boolean" },
      ],
    },
  ],
} as unknown as MergedSchema;

// Concat schema: no groups, so buildInputGroups falls back to `shared:name` keys.
const shared = {
  rows: 3,
  cols: 3,
  parsedCount: 1,
  groups: [],
  joinKeys: [],
  sharedColumns: [
    { name: "customer_id", type: "categorical" },
    { name: "tenure", type: "numeric" },
    { name: "churned", type: "boolean" },
  ],
} as unknown as MergedSchema;

const files = [{ name: "customers.csv", status: "parsed" }] as unknown as ParsedFile[];

const namesOf = (schema: MergedSchema, target: string | null, excluded?: string[]) =>
  buildInputGroups(schema, files, target, excluded)
    .flatMap((g) => g.cols)
    .map((c) => c.name);

describe("buildInputGroups", () => {
  it("drops the target and keeps everything else when nothing is excluded", () => {
    expect(namesOf(grouped, "f1:churned")).toEqual(["customer_id", "tenure"]);
  });

  it("omitting excludedKeys behaves exactly as passing none", () => {
    expect(namesOf(grouped, "f1:churned")).toEqual(namesOf(grouped, "f1:churned", []));
  });

  it("drops excluded columns alongside the target (grouped branch)", () => {
    expect(namesOf(grouped, "f1:churned", ["f1:customer_id"])).toEqual(["tenure"]);
  });

  it("drops excluded columns alongside the target (sharedColumns fallback)", () => {
    expect(namesOf(shared, "shared:churned", ["shared:customer_id"])).toEqual(["tenure"]);
  });

  it("drops excluded columns when there is no target (clustering)", () => {
    expect(namesOf(grouped, null, ["f1:customer_id"])).toEqual(["tenure", "churned"]);
  });

  it("ignores an excluded key that matches no column", () => {
    expect(namesOf(grouped, "f1:churned", ["f1:ghost"])).toEqual(["customer_id", "tenure"]);
  });

  it("drops a group entirely once all of its columns are excluded", () => {
    // buildInputGroups filters out empty groups, so the diagram renders no orphan header.
    expect(
      buildInputGroups(grouped, files, "f1:churned", ["f1:customer_id", "f1:tenure"]),
    ).toEqual([]);
  });
});
