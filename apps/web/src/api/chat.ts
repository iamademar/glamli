/**
 * Assistant chat API (master §5). A plain POST sends one free-text turn from the
 * composer and returns the assistant's reply in one response (no streaming over the
 * wire — `useChat` fake-streams it into the panel with the existing chunker). The
 * backend grounds the answer in verified dataset facts when a `datasetId` is given
 * and remembers the conversation, so follow-up questions work.
 */
import { client } from "./client";
import { parseEdaChecklist } from "./edaChecklists";
import { stageNumberOf } from "@/app/stages";
import type { ChatMessage } from "@/store/assistantStore";

export interface ChatReply {
  reply: string;
}

/** Ask the GLAMLI assistant a free-text question about the dataset / workflow.
 *
 *  `screenContext` is the rendered text of the main panel at send time (see
 *  features/assistant/screenContext), so the assistant can resolve references to what
 *  the participant is looking at. Raw-data tables are stripped before capture. */
export async function sendChat(input: {
  message: string;
  studySessionId: string;
  datasetId?: string;
  stage?: string;
  screenContext?: string;
}): Promise<ChatReply> {
  return client.post<ChatReply>("/chat", input);
}

/** One persisted transcript turn as returned by `GET /api/chat-messages`. */
export interface ChatMessageWire {
  id: string;
  role: "user" | "assistant" | "system";
  stage: string | null;
  /** How to render `content`: `"eda_checklist"` rows carry the card's wire JSON;
   * everything else (`chat`/`orientation`/`welcome`) is markdown text. */
  kind?: string | null;
  content: string;
  createdAt: string;
}

interface ChatMessagesResponse {
  messages: ChatMessageWire[];
}

/** Short HH:MM label for a stored message, matching `nowTime()` for live ones. */
function timeFromIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Map a persisted transcript row to the in-memory chat panel shape. */
export function wireToChatMessage(row: ChatMessageWire): ChatMessage {
  // A checklist row's content is the card's wire JSON; a malformed payload falls
  // through to the plain-text path so an old/bad row can never crash the panel.
  const card = row.kind === "eda_checklist" ? parseEdaChecklist(row.content) : null;
  return {
    id: row.id,
    // The panel only renders user/assistant bubbles; treat any other role as
    // assistant narration rather than dropping it.
    who: row.role === "user" ? "user" : "assistant",
    text: card ? `EDA checklist for \`${card.fileName}\`` : row.content,
    t: timeFromIso(row.createdAt),
    stage: row.stage == null ? null : stageNumberOf(row.stage),
    ...(card ? { card } : {}),
  };
}

/** Load a session's saved chat transcript (chat + orientation), oldest-first. */
export async function fetchChatHistory(studySessionId: string): Promise<ChatMessage[]> {
  const res = await client.get<ChatMessagesResponse>(
    `/chat-messages?studySessionId=${encodeURIComponent(studySessionId)}`,
  );
  return res.messages.map(wireToChatMessage);
}
