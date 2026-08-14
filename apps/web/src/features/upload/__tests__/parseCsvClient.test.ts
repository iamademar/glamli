import { describe, expect, it } from "vitest";

import { detectDelimiter, parseCsvClient, splitLine } from "../parseCsvClient";

describe("detectDelimiter", () => {
  it("picks the delimiter that splits the header the most", () => {
    expect(detectDelimiter("a,b,c")).toBe(",");
    expect(detectDelimiter("a;b;c")).toBe(";");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(detectDelimiter("a|b|c")).toBe("|");
  });
  it("falls back to comma for a single-column header", () => {
    expect(detectDelimiter("only")).toBe(",");
  });
});

describe("splitLine", () => {
  it("trims cells", () => {
    expect(splitLine("a , b ,c", ",")).toEqual(["a", "b", "c"]);
  });
  it("honors quotes around an embedded delimiter", () => {
    expect(splitLine('"a,b",c', ",")).toEqual(["a,b", "c"]);
  });
  it("unescapes a doubled quote inside a quoted field", () => {
    expect(splitLine('"she said ""hi""",x', ",")).toEqual(['she said "hi"', "x"]);
  });
});

describe("parseCsvClient", () => {
  it("splits headers and up to 5 data rows, counting all data rows", () => {
    const text = "a,b\n" + Array.from({ length: 10 }, (_, i) => `${i},${i}`).join("\n");
    const p = parseCsvClient(text);
    expect(p.headers).toEqual(["a", "b"]);
    expect(p.rows).toHaveLength(5);
    expect(p.rowCount).toBe(10);
    expect(p.rowCountApprox).toBe(false);
  });
  it("strips CR and skips empty lines", () => {
    const p = parseCsvClient("a,b\r\n1,2\r\n\r\n3,4\r\n");
    expect(p.rows).toEqual([["1", "2"], ["3", "4"]]);
    expect(p.rowCount).toBe(2);
  });
  it("marks the count approximate when told the text was truncated", () => {
    expect(parseCsvClient("a,b\n1,2", true).rowCountApprox).toBe(true);
  });
});
