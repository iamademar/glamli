/**
 * EDA Checklist API (master §5.3). A plain POST returns the composed four-question
 * checklist card in one response: what's in the data, whether it can be trusted,
 * what each field looks like, and how the fields connect — each with grounded fact
 * lines and a link into an Explore surface. The same camelCase wire JSON is also
 * persisted as the `content` of a `kind="eda_checklist"` chat message, so
 * `parseEdaChecklist` is the one parse path for both the POST response and the
 * history rehydrate.
 */
import { client } from "./client";

export type EdaItemKey = "contents" | "trust" | "fields" | "relationships";
export type EdaLinkTarget = "overview" | "preview" | "visualization" | "technical";

export interface EdaChecklistItem {
  key: EdaItemKey;
  question: string;
  facts: string[];
  /** True → the item starts as "!" (needs the user's eye) instead of "○". */
  attention: boolean;
  link: EdaLinkTarget;
}

export interface EdaChecklist {
  version: number;
  datasetId: string;
  fileName: string;
  intro: string;
  items: EdaChecklistItem[];
}

export interface EdaChecklistResponse {
  /** The persisted `msg_…` id — the card is injected under it so history
   * rehydrate dedupes by id. */
  messageId: string;
  createdAt: string;
  checklist: EdaChecklist;
}

/** Ask GLAMLI to build the EDA checklist for a freshly uploaded dataset. */
export async function requestEdaChecklist(input: {
  datasetId: string;
  studySessionId: string;
  taskAttemptId?: string;
  stage?: string;
}): Promise<EdaChecklistResponse> {
  return client.post<EdaChecklistResponse>("/eda-checklists", input);
}

const ITEM_KEYS: readonly string[] = ["contents", "trust", "fields", "relationships"];
const LINK_TARGETS: readonly string[] = ["overview", "preview", "visualization", "technical"];

/**
 * Parse a persisted `kind="eda_checklist"` message content back into a card.
 * Returns `null` on anything malformed — the panel then falls back to rendering
 * the raw content as text rather than crashing.
 */
export function parseEdaChecklist(content: string): EdaChecklist | null {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw == null) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (typeof obj.datasetId !== "string" || typeof obj.fileName !== "string") return null;
  if (typeof obj.intro !== "string" || !Array.isArray(obj.items)) return null;
  for (const item of obj.items as unknown[]) {
    if (typeof item !== "object" || item == null) return null;
    const it = item as Record<string, unknown>;
    if (!ITEM_KEYS.includes(it.key as string)) return null;
    if (!LINK_TARGETS.includes(it.link as string)) return null;
    if (typeof it.question !== "string" || typeof it.attention !== "boolean") return null;
    if (!Array.isArray(it.facts) || it.facts.some((f) => typeof f !== "string")) return null;
  }
  return obj as unknown as EdaChecklist;
}
