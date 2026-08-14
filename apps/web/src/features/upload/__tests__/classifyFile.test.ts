import { describe, expect, it } from "vitest";

import { bytes, classify, ext } from "../classifyFile";

const file = (name: string, size = 1) =>
  new File([new Uint8Array(size)], name, { type: "application/octet-stream" });

describe("ext", () => {
  it("returns the lowercased extension, or '' when none", () => {
    expect(ext("Data.CSV")).toBe("csv");
    expect(ext("archive.tar.gz")).toBe("gz");
    expect(ext("README")).toBe("");
  });
});

describe("classify", () => {
  it("treats .csv/.arff as data", () => {
    expect(classify(file("a.csv")).kind).toBe("data");
    expect(classify(file("a.arff")).kind).toBe("data");
  });
  it("treats .md/.txt/.names as notes", () => {
    expect(classify(file("README.md")).kind).toBe("note");
    expect(classify(file("notes.txt")).kind).toBe("note");
    expect(classify(file("iris.names")).kind).toBe("note");
  });
  it("treats an extensionless README / notes / dictionary as notes", () => {
    expect(classify(file("README")).kind).toBe("note");
    expect(classify(file("readme")).kind).toBe("note");
    expect(classify(file("dictionary")).kind).toBe("note");
    expect(classify(file("NOTES")).kind).toBe("note");
    // A prefix match is enough (mirrors the mockup's rule).
    expect(classify(file("readme.first")).kind).toBe("note");
  });
  it("skips hidden files with a dedicated reason", () => {
    const c = classify(file(".DS_Store"));
    expect(c.kind).toBe("skip");
    expect(c.why).toMatch(/hidden/i);
  });
  it("skips unknown types and names the extension", () => {
    const c = classify(file("photo.png"));
    expect(c.kind).toBe("skip");
    expect(c.why).toMatch(/\.png/);
  });
});

describe("bytes", () => {
  it("formats B / KB / MB at the boundaries", () => {
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1024)).toBe("1.0 KB");
    expect(bytes(1024 * 1024)).toBe("1.0 MB");
  });
});
