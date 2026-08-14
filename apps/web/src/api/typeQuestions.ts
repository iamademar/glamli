/**
 * Type-tab follow-up questions API (Domain column modal). A plain POST returns the
 * clickable follow-up questions shown under the Type tab — questions only (the answer is
 * produced live by the chat agent via `POST /api/chat` when the user sends one).
 *
 * Unlike `/explore-questions` (one call per dataset, covering every column and tile),
 * this is scoped to ONE column at ONE effective type: the questions describe the controls
 * that specific cast puts on screen. The frontend caches per (column, type) — see
 * `useTypeQuestions` — so switching the type generates a new set while tuning the
 * strategy or bin count reuses the cached one.
 */
import { client } from "./client";

export interface TypeQuestions {
  questions: string[];
}

/** Ask GLAMLI for the Type-tab follow-up questions for one column at one type. */
export async function requestTypeQuestions(input: {
  datasetId: string;
  studySessionId: string;
  column: string;
  wekaType: string;
  stage?: string;
}): Promise<TypeQuestions> {
  return client.post<TypeQuestions>("/type-questions", input);
}
