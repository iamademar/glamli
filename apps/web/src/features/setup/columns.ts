/**
 * Stage 3 (Setup) column derivations, ported from stages.jsx StageSetup. Builds
 * the flat column list (with role + key, mirroring Domain so target keys
 * round-trip) and the per-source-file input groups the flow diagram renders.
 *
 * The input-group columns carry extra fields beyond SchemaColumn — `key`,
 * `isJoinKey`, `sourceName`, `sourceFileName`, `prepNote` — so they are modelled
 * by the local SetupColumn interface here.
 */
import type { ColumnType, MergedSchema, ParsedFile } from "@/api/types";
import { getPrepNote, type PrepNote } from "@/mocks/preview";

/** A flat column entry, mirroring Domain's structure (name/type/role/key). */
export interface FlatCol {
  name: string;
  type: ColumnType;
  role: string;
  key: string;
}

/** A column as it appears in the setup flow diagram, with ML-treatment fields. */
export interface SetupColumn {
  name: string;
  type: ColumnType;
  role: string;
  key: string;
  isJoinKey: boolean;
  sourceName: string;
  sourceFileName: string | null;
  prepNote: PrepNote | null;
}

/** One source-file column block in the flow diagram. */
export interface SetupGroup {
  key: string;
  title: string;
  mono: boolean;
  cols: SetupColumn[];
}

/** One data-type column block for the Setup pipeline's "Input column groups" step. */
export interface SetupTypeGroup {
  type: ColumnType;
  label: string;
  description: string;
  cols: SetupColumn[];
}

// Fixed order + plain-language copy per data type (mirrors the mockup's three cards).
const TYPE_META: Record<ColumnType, { label: string; description: string }> = {
  numeric: {
    label: "Numeric",
    description: "Numbers that most models can use directly.",
  },
  categorical: {
    label: "Categorical",
    description: "Text categories that need to be converted before modelling.",
  },
  boolean: {
    label: "Boolean",
    description: "Yes/no columns that behave like simple indicators.",
  },
};

const TYPE_ORDER: ColumnType[] = ["numeric", "categorical", "boolean"];

/**
 * Regroup the flat input columns by data type into the three cards the pipeline's
 * "Input column groups" step renders. Always returns all three groups in a stable
 * order (a group may be empty); the real SetupColumn objects are preserved so a
 * clicked column chip still opens its per-feature explainer.
 */
export function buildTypeGroups(inputCols: SetupColumn[]): SetupTypeGroup[] {
  return TYPE_ORDER.map((type) => ({
    type,
    label: TYPE_META[type].label,
    description: TYPE_META[type].description,
    cols: inputCols.filter((c) => c.type === type),
  }));
}

/** Flatten the merged schema into the ordered flat column list (with keys). */
export function buildFlatCols(schema: MergedSchema): FlatCol[] {
  return [
    ...schema.sharedColumns.map((c) => ({
      name: c.name,
      type: c.type,
      role: "normal",
      key: "shared:" + c.name,
    })),
    ...schema.groups.flatMap((g) =>
      g.columns.map((c) => ({
        name: c.name,
        type: c.type,
        role: c.role || "normal",
        key: g.fileId + ":" + c.name,
      })),
    ),
  ];
}

/**
 * Group input columns by source file so the diagram can render one column per
 * CSV under a filename header. For concat schemas (no schema.groups), fall back
 * to a single "Shared across sources" column. When `targetKey` is provided
 * (supervised branch), the target column is excluded; pass null for clustering.
 *
 * `excludedKeys` are the columns the user dropped from the model on Domain (same
 * composite `fileId:name` keys — Domain and the merged schema key columns identically
 * for a single file). They are removed outright rather than de-emphasized, exactly like
 * the target, so the rendered chips always match the "N inputs" count beside them.
 */
export function buildInputGroups(
  schema: MergedSchema,
  files: ParsedFile[],
  targetKey: string | null,
  excludedKeys: string[] = [],
): SetupGroup[] {
  const joinKeyNames = new Set(
    schema.groups.flatMap((g) => g.columns.filter((c) => c.role === "joinKey").map((c) => c.name)),
  );
  const filesByName = new Map(files.map((f) => [f.name, f]));
  const excluded = new Set(excludedKeys);
  const isInput = (key: string) => key !== targetKey && !excluded.has(key);

  if (schema.groups.length > 0) {
    return schema.groups
      .map((g): SetupGroup => {
        const sourceFile = filesByName.get(g.name);
        return {
          key: g.fileId,
          title: g.name,
          mono: true,
          cols: g.columns
            // Drop right-side duplicates flagged as joinKey by mergedSchema.
            .filter((c) => c.role !== "joinKey")
            .map(
              (c): SetupColumn => ({
                name: c.name,
                type: c.type,
                role: c.role || "normal",
                key: g.fileId + ":" + c.name,
                isJoinKey: joinKeyNames.has(c.name),
                sourceName: g.name,
                sourceFileName: g.name,
                prepNote: getPrepNote(c.name, sourceFile),
              }),
            )
            .filter((c) => isInput(c.key)),
        };
      })
      .filter((g) => g.cols.length > 0);
  }

  const firstParsed = files.find((f) => f.status === "parsed");
  return [
    {
      key: "shared",
      title: "Shared across sources",
      mono: false,
      cols: schema.sharedColumns
        .map(
          (c): SetupColumn => ({
            name: c.name,
            type: c.type,
            role: "normal",
            key: "shared:" + c.name,
            isJoinKey: false,
            sourceName: "Shared across sources",
            sourceFileName: firstParsed?.name ?? null,
            prepNote: getPrepNote(c.name, firstParsed),
          }),
        )
        .filter((c) => isInput(c.key)),
    },
  ].filter((g) => g.cols.length > 0);
}
