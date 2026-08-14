import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { WekaClient } from "../client.js";
import { run } from "./util.js";

export function register(server: McpServer, client: WekaClient): void {
  server.registerTool(
    "weka_list_datasets",
    {
      title: "List datasets",
      description: "List uploaded datasets with format and size.",
      inputSchema: {},
    },
    async () => run(() => client.get("/datasets")),
  );

  server.registerTool(
    "weka_get_dataset",
    {
      title: "Dataset metadata",
      description: "Get a dataset's attributes, types, instance count, and class attribute.",
      inputSchema: { name: z.string() },
    },
    async ({ name }) => run(() => client.get(`/datasets/${encodeURIComponent(name)}`)),
  );

  server.registerTool(
    "weka_dataset_rows",
    {
      title: "Sample dataset rows",
      description:
        "Sample real rows matching a single-feature bin predicate — either a numeric [lo, hi) range or a nominal value. Returns each row as {column: value} plus the class attribute name. Powers the example-rows drilldown behind a feature bin.",
      inputSchema: {
        name: z.string(),
        attribute: z.string(),
        lo: z.number().optional().describe("Numeric range lower bound; give with 'hi'"),
        hi: z.number().optional().describe("Numeric range upper bound (inclusive on the dataset max); give with 'lo'"),
        value: z.string().optional().describe("Nominal value to match instead of a numeric range"),
        sample: z.number().int().optional().describe("Max rows to return (default 40)"),
        seed: z.number().int().optional(),
      },
    },
    async ({ name, attribute, lo, hi, value, sample, seed }) =>
      run(() =>
        client.get(`/datasets/${encodeURIComponent(name)}/rows`, { attribute, lo, hi, value, sample, seed }),
      ),
  );

  server.registerTool(
    "weka_upload_dataset",
    {
      title: "Upload dataset",
      description:
        "Upload an ARFF or CSV file from a local path. The last attribute is treated as the class.",
      inputSchema: {
        filePath: z.string().describe("Absolute path to a .arff or .csv file on disk"),
        name: z.string().optional().describe("Stored name (no extension); defaults to the filename"),
      },
    },
    async ({ filePath, name }) => run(() => client.uploadDataset(name, filePath)),
  );

  server.registerTool(
    "weka_delete_dataset",
    {
      title: "Delete dataset",
      description: "Remove an uploaded dataset.",
      inputSchema: { name: z.string() },
    },
    async ({ name }) => run(() => client.del(`/datasets/${encodeURIComponent(name)}`)),
  );
}
