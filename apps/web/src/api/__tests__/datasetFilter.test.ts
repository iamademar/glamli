/** filterDatasetRows: wire shape of POST /datasets/{id}/filter. */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../client";
import { filterDatasetRows, type DatasetFilterResult } from "../datasets";

const RESULT: DatasetFilterResult = {
  matchCount: 3,
  totalCount: 10,
  sampled: false,
  columns: [
    { name: "age", type: "numeric" },
    { name: "job", type: "categorical", values: ["admin.", "technician"] },
  ],
  rows: [
    [37, "admin."],
    [45, null],
  ],
};

afterEach(() => vi.unstubAllGlobals());

describe("filterDatasetRows", () => {
  it("POSTs structured rules and returns the parsed result", async () => {
    const fetchMock = vi.fn(
      () => new Response(JSON.stringify(RESULT), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await filterDatasetRows(
      "dataset_001",
      [{ column: "age", operator: "gte", value: 30 }],
      "all",
    );
    expect(result).toEqual(RESULT);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/datasets/dataset_001/filter");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      rules: [{ column: "age", operator: "gte", value: 30 }],
      mode: "all",
      limit: 50,
    });
  });

  it("throws ApiError with the backend detail on failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Response(JSON.stringify({ detail: "'nope' is not an attribute of this dataset" }), {
            status: 422,
          }),
      ),
    );
    const err = await filterDatasetRows("dataset_001", [
      { column: "nope", operator: "eq", value: 1 },
    ], "all").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(422);
    expect((err as ApiError).message).toMatch(/not an attribute/);
  });
});
