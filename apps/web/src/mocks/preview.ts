/**
 * Preview/value helpers, ported verbatim from data.jsx: categorical value
 * extraction, full-row synthesis for the Explore viewer, prep notes, and the
 * topbar subtitle.
 */
import type { Fixture, ParsedFile, PreviewCell, PreviewRow } from "@/api/types";

import { FILE_FIXTURES } from "./fixtures";

function resolveFixture(fixtureOrName: Fixture | string): Fixture | undefined {
  return typeof fixtureOrName === "string"
    ? Object.values(FILE_FIXTURES).find((f) => f.name === fixtureOrName)
    : fixtureOrName;
}

/** Unique, insertion-ordered string values for a column (for <select>s). */
export function extractCategoricalValues(
  fixtureOrName: Fixture | string,
  colName: string,
): string[] {
  const fixture = resolveFixture(fixtureOrName);
  if (!fixture) return [];
  const idx = fixture.columns.findIndex((c) => c.name === colName);
  if (idx < 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of fixture.preview || []) {
    const v = row[idx];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (!s) continue;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/** First preview row's cell for a column (seeds form defaults). */
export function firstPreviewValue(
  fixtureOrName: Fixture | string,
  colName: string,
): PreviewCell | undefined {
  const fixture = resolveFixture(fixtureOrName);
  if (!fixture) return undefined;
  const idx = fixture.columns.findIndex((c) => c.name === colName);
  if (idx < 0) return undefined;
  const row = (fixture.preview || [])[0];
  return row ? row[idx] : undefined;
}

/** Synthesize the full dataset for the CSV viewer (lazy, never stored). */
export function generateFullRows(fixtureOrName: Fixture | string): PreviewRow[] {
  const fixture = resolveFixture(fixtureOrName);
  if (!fixture) return [];

  const cols = fixture.columns || [];
  const preview = fixture.preview || [];
  const CAP = 5000;
  const target = Math.min(fixture.rows || preview.length, CAP);

  const gens = cols.map((col, ci) => {
    const sampleVals = preview.map((r) => r[ci]).filter((v) => v !== undefined && v !== null);
    const isFirstIdLike = ci === 0 && /(^|_)id$/i.test(col.name);

    if (isFirstIdLike) {
      return (i: number): PreviewCell => "C-" + (1000 + i);
    }
    if (col.type === "numeric") {
      const nums = sampleVals.map(Number).filter((n) => !Number.isNaN(n));
      const min = nums.length ? Math.min(...nums) : 0;
      const max = nums.length ? Math.max(...nums) : 100;
      let decimals = 0;
      for (const v of sampleVals) {
        const s = String(v);
        const dot = s.indexOf(".");
        if (dot >= 0) decimals = Math.max(decimals, s.length - dot - 1);
      }
      return (): PreviewCell => {
        const raw = min + Math.random() * (max - min);
        return decimals > 0 ? Number(raw.toFixed(decimals)) : Math.round(raw);
      };
    }
    const opts: PreviewCell[] = [];
    const seen = new Set<string>();
    for (const v of sampleVals) {
      const s = String(v);
      if (!seen.has(s)) {
        seen.add(s);
        opts.push(v);
      }
    }
    const fallback = opts.length ? opts : [""];
    return (): PreviewCell => fallback[Math.floor(Math.random() * fallback.length)];
  });

  const rows: PreviewRow[] = [];
  for (let i = 0; i < target; i++) {
    if (i < preview.length) {
      rows.push(preview[i].slice());
    } else {
      rows.push(cols.map((_, ci) => gens[ci](i)));
    }
  }
  return rows;
}

export interface PrepNote {
  headline: string;
  paragraphs: string[];
  before: [string, string][];
  after: [string, string][];
}

/** Per-column auto data-preparation notes (Stage 3 input-node tooltip). */
const PREP_NOTES: Record<string, (rows: number | undefined) => PrepNote> = {
  plan_tier: (rows) => ({
    headline: "I'll group discontinued plan tiers into `Basic` before training.",
    paragraphs: [
      "Your data has 5 plan tiers. Two — `Legacy-Bronze` and `Legacy-Silver` — only appear in 47 rows total. That's not enough for the model to learn a reliable pattern from, so I'll roll them into `Basic` (the closest current tier in price).",
      "Rows affected: 47 of " +
        (rows ? rows.toLocaleString() : "?") +
        " (" +
        (rows ? ((47 / rows) * 100).toFixed(1) : "?") +
        "%)",
    ],
    before: [
      ["Basic", "2,104"],
      ["Standard", "1,389"],
      ["Premium", "731"],
      ["Legacy-Bronze", "29"],
      ["Legacy-Silver", "18"],
    ],
    after: [
      ["Basic", "2,151"],
      ["Standard", "1,389"],
      ["Premium", "731"],
      ["Legacy-Bronze", "—"],
      ["Legacy-Silver", "—"],
    ],
  }),
};

export function getPrepNote(colName: string, sourceFile?: ParsedFile): PrepNote | null {
  const factory = PREP_NOTES[colName];
  if (!factory) return null;
  return factory(sourceFile?.rows);
}

/** String copy for the topbar's right-of-brand meta. */
export function topbarSubtitle(files: ParsedFile[]): string {
  const parsed = (files || []).filter((f) => f.status !== "refused");
  if (parsed.length === 0) return "";
  if (parsed.length === 1) return parsed[0].name.replace(/\.csv$/i, "");
  if (parsed.length === 2) {
    return parsed.map((f) => f.name.replace(/\.csv$/i, "")).join(" + ");
  }
  return parsed.length + " sources";
}
