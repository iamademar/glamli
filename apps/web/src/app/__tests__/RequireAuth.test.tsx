/**
 * RequireAuth / PublicOnly — the auth route guards. There are no accounts, so
 * signed-out visitors always bounce to /welcome (the anonymous session start),
 * and PublicOnly keeps signed-in participants off it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";

import { ApiError } from "@/api/client";
import { renderWithProviders } from "@/test/renderWithProviders";

const fetchMe = vi.fn();
vi.mock("@/api/auth", () => ({
  fetchMe: () => fetchMe(),
}));

import { PublicOnly, RequireAuth } from "@/app/RequireAuth";

const USER = { id: "user_1", email: null, name: null, createdAt: "2026-07-03" };

beforeEach(() => {
  fetchMe.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function renderGuarded(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/welcome" element={<div>welcome page</div>} />
      <Route path="/dashboard" element={<div>dashboard page</div>} />
      <Route
        path="/secret"
        element={
          <RequireAuth>
            <div>secret content</div>
          </RequireAuth>
        }
      />
      <Route
        path="/public-only"
        element={
          <PublicOnly>
            <div>public form</div>
          </PublicOnly>
        }
      />
    </Routes>,
    { route },
  );
}

describe("RequireAuth", () => {
  it("renders children when signed in", async () => {
    fetchMe.mockResolvedValue(USER);
    renderGuarded("/secret");
    expect(await screen.findByText("secret content")).toBeInTheDocument();
  });

  it("redirects to /welcome when not signed in", async () => {
    fetchMe.mockRejectedValue(new ApiError(401, "not authenticated"));
    renderGuarded("/secret");
    expect(await screen.findByText("welcome page")).toBeInTheDocument();
    expect(screen.queryByText("secret content")).not.toBeInTheDocument();
  });
});

describe("PublicOnly", () => {
  it("renders children when signed out", async () => {
    fetchMe.mockRejectedValue(new ApiError(401, "not authenticated"));
    renderGuarded("/public-only");
    expect(await screen.findByText("public form")).toBeInTheDocument();
  });

  it("redirects signed-in users to /dashboard", async () => {
    // This is what stops a signed-in participant re-submitting /welcome and
    // minting a second, orphaning participant.
    fetchMe.mockResolvedValue(USER);
    renderGuarded("/public-only");
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
    expect(screen.queryByText("public form")).not.toBeInTheDocument();
  });
});
