/**
 * Auth API wrappers. The session itself travels in an HttpOnly cookie set by
 * the backend — nothing token-shaped is stored client-side; `fetchMe` is the
 * single source of truth for "who is signed in".
 */
import { client } from "./client";

/** Self-reported at session start, editable later. Drives agent explanation tone. */
export type MlExpertise = "beginner" | "intermediate" | "advanced";

/** UserResponse on the wire. email/name are always null — participants are anonymous. */
export interface User {
  id: string;
  email: string | null;
  name: string | null;
  mlExpertise: MlExpertise;
  /** Optional free-text background captured at anonymous session start. */
  mlExperienceNote?: string | null;
  createdAt: string;
}

/** Start an anonymous study session: no account, sets the cookie. The only way in. */
export function startAnonymous(input: {
  mlExpertise: MlExpertise;
  mlExperienceNote?: string;
}): Promise<User> {
  return client.post<User>("/auth/anonymous", input);
}

export function updateMlExpertise(mlExpertise: MlExpertise): Promise<User> {
  return client.patch<User>("/auth/me", { mlExpertise });
}

export function logout(): Promise<void> {
  return client.post<void>("/auth/logout");
}

/** 401s (ApiError) when not signed in. */
export function fetchMe(): Promise<User> {
  return client.get<User>("/auth/me");
}
