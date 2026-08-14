/// <reference types="vitest/config" />
import path from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  // Honour the worktree's .env so multiple checkouts can run side by side on
  // their own ports without colliding. `VITE_PORT` chooses this dev server's
  // port; `VITE_API_PORT` points the /api proxy at the matching FastAPI.
  const env = loadEnv(mode, __dirname, "");
  const devPort = Number(env.VITE_PORT) || 5173;
  const apiPort = Number(env.VITE_API_PORT) || 8000;

  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src"),
      },
    },
    server: {
      port: devPort,
      proxy: {
        // Forward API calls to FastAPI in dev so the frontend can stay same-origin.
        "/api": {
          target: `http://localhost:${apiPort}`,
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["src/test/setup.ts"],
      css: false,
    },
  };
});
