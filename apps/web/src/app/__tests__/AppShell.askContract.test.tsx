/**
 * The shell's `main.panel` contract.
 *
 * Point-and-ask (useAskMode) and the chat's screen capture (captureScreenContext) both
 * locate the main panel with MAIN_PANEL_SELECTOR. Neither throws when it is missing:
 * ask-mode attaches no listener and screen capture returns "". So dropping the class
 * from AppShell — as the design-system migration did — breaks both features app-wide
 * while every test still passes.
 *
 * It passed because the existing ask-mode suites each build their own
 * `<main class="panel">` fixture (useAskMode.test.tsx, screenContext.test.ts,
 * ChatPanel.askVeil.test.tsx). A fixture that constructs the contract under test can
 * never detect the real shell violating it. These tests render the REAL AppShell for
 * that reason; rewriting them against a fixture would restore the blind spot.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "@testing-library/react";

import { MAIN_PANEL_SELECTOR, captureScreenContext } from "@/features/assistant/screenContext";
import { renderWithProviders, resetStores } from "@/test/renderWithProviders";
import { useUiStore } from "@/store/uiStore";

import { AppShell } from "@/app/AppShell";

const ROUTE = "/projects/project_test/upload";

beforeEach(() => {
  resetStores();
  useUiStore.setState({ askMode: false, composerDraft: "", composerSeed: null });
});
afterEach(() => {
  resetStores();
});

describe("AppShell main.panel contract", () => {
  it("renders a main element matching MAIN_PANEL_SELECTOR", () => {
    renderWithProviders(<AppShell />, { route: ROUTE });

    expect(document.querySelector(MAIN_PANEL_SELECTOR)).not.toBeNull();
  });

  it("arms point-and-ask against the real shell and seeds a question on click", () => {
    renderWithProviders(<AppShell />, { route: ROUTE });

    // An askable block inside the real panel. Appended rather than relying on stage
    // content so the test asserts the SHELL's contract, not any one stage's markup.
    const panel = document.querySelector<HTMLElement>(MAIN_PANEL_SELECTOR)!;
    const tile = document.createElement("button");
    tile.className = "xp-tile";
    tile.innerHTML = `<div class="xp-tile-big">0 missing</div>`;
    let tileClicks = 0;
    tile.addEventListener("click", () => {
      tileClicks += 1;
    });
    panel.appendChild(tile);

    // Arming has to happen after mount: useAskMode queries for the panel inside an
    // effect that only runs while askMode is on.
    act(() => {
      useUiStore.setState({ askMode: true });
    });

    act(() => {
      tile
        .querySelector(".xp-tile-big")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    // The listener attached, resolved the whole tile, and seeded the composer.
    expect(useUiStore.getState().composerDraft).toContain("0 missing");
    // Capture-phase interception beat the tile's own handler (which would open a modal).
    expect(tileClicks).toBe(0);
    // Asking disarms the mode.
    expect(useUiStore.getState().askMode).toBe(false);
  });

  it("captures screen context from the real shell", () => {
    renderWithProviders(<AppShell />, { route: ROUTE });

    const panel = document.querySelector<HTMLElement>(MAIN_PANEL_SELECTOR)!;
    panel.appendChild(document.createTextNode("a distinctive phrase on screen"));

    // Defaults to the main panel: "" here means chat requests ship without context.
    expect(captureScreenContext()).toContain("a distinctive phrase on screen");
  });
});
