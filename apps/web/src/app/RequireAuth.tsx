/**
 * Route guards around the signed-in state. `GET /api/auth/me` (cached under
 * queryKeys.me()) is the single source of truth — there is no client-side
 * token. There are no accounts: `RequireAuth` sends signed-out visitors to
 * /welcome to start an anonymous session, and `PublicOnly` keeps signed-in
 * participants off /welcome (re-submitting it would mint a second, orphaning
 * participant).
 */
import { type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";

import { fetchMe } from "@/api/auth";
import { queryKeys } from "@/api/queryKeys";

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me(),
    queryFn: fetchMe,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
}

function CenteredSpinner() {
  return (
    <div
      style={{
        height: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div className="loader" />
    </div>
  );
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();

  if (me.isLoading) return <CenteredSpinner />;
  if (!me.data) return <Navigate to="/welcome" replace />;
  return <>{children}</>;
}

export function PublicOnly({ children }: { children: ReactNode }) {
  const me = useMe();

  if (me.isLoading) return <CenteredSpinner />;
  if (me.data) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}
