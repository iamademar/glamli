/**
 * Tests for the real-dataset profile → ParsedFile mapping (slice 05). The wire
 * shape is produced by the backend; here we lock the client-side projection.
 */
import { describe, expect, it } from "vitest";

import { profileToParsedFile, type DatasetProfile } from "../datasets";

const PROFILE: DatasetProfile = {
  id: "dataset_abc123",
  status: "ready",
  name: "iris.arff",
  size: "5 KB",
  rows: 150,
  cols: 4,
  blurb: "150 rows · 4 columns · target: class",
  columns: [
    { name: "sepallength", type: "numeric" },
    { name: "flag", type: "boolean" },
    { name: "class", type: "categorical" },
  ],
  preview: [
    [5.1, "y", "a"],
    [4.9, "n", "b"],
  ],
  classAttribute: "class",
  summary: null,
  error: null,
};

describe("profileToParsedFile", () => {
  it("keeps the client id and records the server datasetId", () => {
    const pf = profileToParsedFile(PROFILE, "upload-1-123");
    expect(pf.id).toBe("upload-1-123"); // client id preserved (animation continuity)
    expect(pf.datasetId).toBe("dataset_abc123"); // server id for Explore
  });

  it("maps the rendered fields and marks the file parsed", () => {
    const pf = profileToParsedFile(PROFILE, "upload-1-123");
    expect(pf.status).toBe("parsed");
    expect(pf.rows).toBe(150);
    expect(pf.cols).toBe(4);
    expect(pf.name).toBe("iris.arff");
    expect(pf.blurb).toContain("target: class");
    expect(pf.columns.map((c) => c.type)).toEqual(["numeric", "boolean", "categorical"]);
  });

  it("deep-copies columns and preview (no shared references with the profile)", () => {
    const pf = profileToParsedFile(PROFILE, "upload-1-123");
    expect(pf.columns).not.toBe(PROFILE.columns);
    expect(pf.preview).not.toBe(PROFILE.preview);
    expect(pf.preview[0]).toEqual([5.1, "y", "a"]);
  });
});
