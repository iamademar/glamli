/**
 * parseEdaChecklist — the single parse path shared by the POST response and the
 * persisted `kind="eda_checklist"` history rows. Anything malformed must return
 * null (the panel then falls back to plain text), never throw.
 */
import { describe, expect, it } from "vitest";

import { parseEdaChecklist } from "@/api/edaChecklists";

const VALID = {
  version: 1,
  datasetId: "dataset_1",
  fileName: "bank-full.csv",
  intro: "Four questions:",
  items: [
    {
      key: "contents",
      question: "What information is in the dataset?",
      facts: ["45,211 rows and 17 columns."],
      attention: false,
      link: "overview",
    },
    {
      key: "trust",
      question: "Is the data quality good?",
      facts: ["No missing values were detected."],
      attention: true,
      link: "preview",
    },
    {
      key: "fields",
      question: "What does each column look like?",
      facts: [],
      attention: false,
      link: "visualization",
    },
    {
      key: "relationships",
      question: "How are the columns connected?",
      facts: [],
      attention: false,
      link: "technical",
    },
  ],
};

describe("parseEdaChecklist", () => {
  it("parses a valid wire payload", () => {
    const card = parseEdaChecklist(JSON.stringify(VALID));
    expect(card).not.toBeNull();
    expect(card?.datasetId).toBe("dataset_1");
    expect(card?.items).toHaveLength(4);
    expect(card?.items[1].attention).toBe(true);
    expect(card?.items[3].link).toBe("technical");
  });

  it("returns null for non-JSON content", () => {
    expect(parseEdaChecklist("Hey, you just uploaded `churn.csv`.")).toBeNull();
  });

  it("returns null for JSON that is not an object", () => {
    expect(parseEdaChecklist('"a string"')).toBeNull();
    expect(parseEdaChecklist("[1, 2]")).toBeNull();
    expect(parseEdaChecklist("null")).toBeNull();
  });

  it("returns null for an unknown payload version", () => {
    expect(parseEdaChecklist(JSON.stringify({ ...VALID, version: 2 }))).toBeNull();
  });

  it("returns null when required fields are missing or wrong-typed", () => {
    const { fileName: _dropped, ...noFileName } = VALID;
    expect(parseEdaChecklist(JSON.stringify(noFileName))).toBeNull();
    expect(parseEdaChecklist(JSON.stringify({ ...VALID, items: "nope" }))).toBeNull();
  });

  it("returns null for an item with an unknown key or link", () => {
    const badKey = { ...VALID, items: [{ ...VALID.items[0], key: "mystery" }] };
    expect(parseEdaChecklist(JSON.stringify(badKey))).toBeNull();
    const badLink = { ...VALID, items: [{ ...VALID.items[0], link: "elsewhere" }] };
    expect(parseEdaChecklist(JSON.stringify(badLink))).toBeNull();
  });

  it("returns null for non-string facts", () => {
    const badFacts = { ...VALID, items: [{ ...VALID.items[0], facts: [42] }] };
    expect(parseEdaChecklist(JSON.stringify(badFacts))).toBeNull();
  });
});
