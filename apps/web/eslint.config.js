// ESLint 9 flat config for glamli-web.
//
// Type-aware linting (typescript-eslint recommendedTypeChecked) for TS/React,
// with React + React Hooks rules. Noisy type-driven rules are downgraded to
// "warn" so `eslint .` exits 0 during the study freeze — real breakage
// (rules-of-hooks, no-undef, ...) stays an error.
//
// This config is read only by the ESLint CLI. It is not imported by app code,
// Vite, or the build, and has zero effect on runtime/UI behaviour.

import js from "@eslint/js";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // Global ignores — build output, deps, and (future) test artifacts.
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      ".vite/**",
      // This config is JS tooling, not part of the TS project — don't lint it
      // with the type-aware parser (it isn't in tsconfig's project graph).
      "eslint.config.js",
    ],
  },

  // Don't flag existing `eslint-disable` directives as "unused". The codebase's
  // 11 hand-authored react-hooks/exhaustive-deps directives were written
  // against an older plugin version whose dependency analysis differed
  // slightly; treat them as intentional and leave the source untouched.
  {
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },

  // Base JS + type-aware TS recommendations for all source.
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  // Type-aware parser wiring: let typescript-eslint discover tsconfig.json.
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // React rules for TSX/TS. jsx-runtime disables the React-in-scope rules
  // (automatic JSX transform — `jsx: "react-jsx"` in tsconfig).
  {
    files: ["**/*.{ts,tsx}"],
    ...react.configs.flat.recommended,
    settings: { react: { version: "detect" } },
  },
  {
    files: ["**/*.{ts,tsx}"],
    ...react.configs.flat["jsx-runtime"],
  },

  // React Hooks. The plugin's "recommended-latest" preset enables the new
  // React-Compiler ruleset (immutability/purity/static-components/... as
  // errors) which this codebase was never written against. We register the
  // plugin manually and enable only the two classic rules the code was linted
  // with — rules-of-hooks (error) and exhaustive-deps (warn) — which keeps the
  // 11 existing exhaustive-deps disable directives valid without imposing a new
  // ruleset (and without touching any source).
  {
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },

  // Browser globals for application source.
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
  },

  // Vitest globals for tests (vitest runs with globals: true).
  {
    files: ["src/**/*.test.{ts,tsx}", "src/**/__tests__/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.vitest } },
  },

  // Node globals for root tooling files (vite.config.ts, this config).
  {
    files: ["*.{ts,js}", "vite.config.ts"],
    languageOptions: { globals: { ...globals.node } },
  },

  // Downgrade noisy type-aware rules to warnings so the existing codebase
  // lints clean (exit 0) without editing source. These surface real issues
  // but are not worth blocking on before the study freeze.
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unsafe-assignment": "warn",
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-call": "warn",
      "@typescript-eslint/no-unsafe-argument": "warn",
      "@typescript-eslint/no-unsafe-return": "warn",
      "@typescript-eslint/no-floating-promises": "warn",
      "@typescript-eslint/no-misused-promises": "warn",
      "@typescript-eslint/no-unused-vars": "warn",
      "@typescript-eslint/no-redundant-type-constituents": "warn",
      "@typescript-eslint/restrict-template-expressions": "warn",
      // Benign existing findings (redundant casts, apostrophes in JSX text) —
      // report but don't block, and don't edit source before the freeze.
      "@typescript-eslint/no-unnecessary-type-assertion": "warn",
      "react/no-unescaped-entities": "warn",
    },
  },
);
