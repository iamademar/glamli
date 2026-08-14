/**
 * App-wide providers: TanStack Query client + the theme effect. Wraps the router.
 */
import { type ReactNode } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ThemeEffect } from "./ThemeEffect";

// Exported so main.tsx's unauthorized handler can clear it outside React.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeEffect />
      {children}
    </QueryClientProvider>
  );
}
