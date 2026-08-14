/**
 * Typed fetch wrapper for the real backend. Requests go to /api/* (Vite proxies
 * to the FastAPI dev server) and carry the HttpOnly session cookie
 * (credentials: same-origin). A 401 on any non-auth endpoint means the session
 * died mid-use (expired/revoked) — the registered unauthorized handler bounces
 * the app to /welcome (registered in main.tsx to avoid a client↔router cycle).
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let onUnauthorized: (() => void) | null = null;

/** Register the app-level reaction to a mid-session 401 (navigate to /welcome). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = body.detail ?? detail;
    } catch {
      /* ignore non-JSON error bodies */
    }
    // Auth endpoints legitimately 401 (probing /me on a signed-out boot) — only
    // a dead session on an app endpoint should trigger the global redirect.
    // Removing this guard would loop /welcome against its own /me check.
    if (res.status === 401 && !path.startsWith("/auth")) {
      onUnauthorized?.();
    }
    throw new ApiError(res.status, detail);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const client = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PUT", body: body === undefined ? undefined : JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: "PATCH", body: body === undefined ? undefined : JSON.stringify(body) }),
};
