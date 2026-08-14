/**
 * Log out everywhere it matters: revoke the server session (best-effort),
 * reset all client stores (session identity, persisted workflow, assistant
 * transcript), drop the query cache (me/projects/session), and land on the
 * homepage. Deliberately not /welcome: there are no accounts, so landing
 * straight on the start form invites one participant to open a second session.
 */
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { logout } from "@/api/auth";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

export function useLogout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return useCallback(() => {
    // Revoke server-side, but never block local logout on a network failure.
    void logout().catch(() => {});
    useSessionStore.getState().clear();
    useWorkflowStore.getState().reset();
    useAssistantStore.getState().clear();
    queryClient.clear();
    navigate("/");
  }, [navigate, queryClient]);
}
