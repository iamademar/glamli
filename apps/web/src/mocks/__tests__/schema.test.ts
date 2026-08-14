/**
 * Tests for the densest pure logic the stages depend on: classify (join vs
 * concat vs refused) and mergedSchema (single / join chain / concat chain).
 */
import { describe, expect, it } from "vitest";

import { classify, makeFile, mergedSchema } from "../schema";

describe("classify", () => {
  it("returns null for the first file (no prior schema)", () => {
    expect(classify(null, makeFile("customer_churn"))).toBeNull();
  });

  it("classifies a shared-id file as a join", () => {
    const churn = makeFile("customer_churn");
    const tickets = makeFile("support_tickets");
    const result = classify(mergedSchema([churn], []), tickets);
    expect(result?.kind).toBe("join");
    expect(result?.keys?.[0]).toEqual(["customer_id", "customer_id"]);
  });

  it("classifies same-schema files as a concat", () => {
    const s23 = makeFile("sales_2023");
    const s24 = makeFile("sales_2024");
    const result = classify(mergedSchema([s23], []), s24);
    expect(result?.kind).toBe("concat");
    expect(result?.stats.resultRows).toBe(s23.rows + s24.rows);
  });

  it("refuses an unrelated file", () => {
    const churn = makeFile("customer_churn");
    const weather = makeFile("weather_2023");
    const result = classify(mergedSchema([churn], []), weather);
    expect(result?.kind).toBe("refused");
  });

  it("honours a hint to pick a different join key", () => {
    const churn = makeFile("customer_churn");
    // weather has no shared cols; a hint naming a column on each side forces a join.
    const weather = makeFile("weather_2023");
    const result = classify(mergedSchema([churn], []), weather, "join customer_id to date");
    expect(result?.kind).toBe("join");
  });
});

describe("mergedSchema", () => {
  it("returns an empty schema for no files", () => {
    const s = mergedSchema([], []);
    expect(s.parsedCount).toBe(0);
    expect(s.groups).toHaveLength(0);
  });

  it("builds a single-file schema with one group", () => {
    const churn = makeFile("customer_churn");
    const s = mergedSchema([churn], []);
    expect(s.parsedCount).toBe(1);
    expect(s.groups).toHaveLength(1);
    expect(s.groups[0].columns).toHaveLength(churn.columns.length);
    expect(s.rows).toBe(churn.rows);
  });

  it("marks the join key with role joinKey on the right file", () => {
    const churn = makeFile("customer_churn", { id: "f1" });
    const tickets = makeFile("support_tickets", { id: "f2" });
    const merge = classify(mergedSchema([churn], []), tickets)!;
    const s = mergedSchema([churn, tickets], [merge]);
    const rightGroup = s.groups.find((g) => g.fileId === "f2")!;
    const keyCol = rightGroup.columns.find((c) => c.name === "customer_id")!;
    expect(keyCol.role).toBe("joinKey");
    expect(s.joinKeys).toHaveLength(1);
  });

  it("collapses a concat chain into shared columns", () => {
    const s23 = makeFile("sales_2023", { id: "f1" });
    const s24 = makeFile("sales_2024", { id: "f2" });
    const merge = classify(mergedSchema([s23], []), s24)!;
    const s = mergedSchema([s23, s24], [merge]);
    expect(s.groups).toHaveLength(0);
    expect(s.sharedColumns).toHaveLength(s23.columns.length);
    expect(s.rows).toBe(s23.rows + s24.rows);
  });

  it("applies type overrides by key", () => {
    const churn = makeFile("customer_churn", { id: "f1" });
    const s = mergedSchema([churn], [], { "f1:tenure_months": "categorical" });
    const col = s.groups[0].columns.find((c) => c.name === "tenure_months")!;
    expect(col.type).toBe("categorical");
  });
});
