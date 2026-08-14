/** Anonymous study entry: expertise selection, note normalisation, navigation.
 *
 * Queries go through roles and accessible names only — never a class or a
 * style — so these survive the page being restyled again. Note vitest runs with
 * `css: false`, so nothing here can assert on the design system's visual layer;
 * that is covered by the static checks on the scoped stylesheet instead.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";

import { renderWithProviders } from "@/test/renderWithProviders";

const startAnonymous = vi.fn();
vi.mock("@/api/auth", () => ({
  startAnonymous: (input: unknown) => startAnonymous(input),
}));

import { WelcomeAnonymous } from "@/features/auth/WelcomeAnonymous";

const USER = {
  id: "user_anon_1",
  email: null,
  name: null,
  mlExpertise: "beginner",
  createdAt: "2026-08-13",
};

function renderWelcome() {
  return renderWithProviders(
    <Routes>
      <Route path="/welcome" element={<WelcomeAnonymous />} />
      <Route path="/dashboard" element={<div>dashboard page</div>} />
    </Routes>,
    { route: "/welcome" },
  );
}

beforeEach(() => {
  startAnonymous.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("WelcomeAnonymous", () => {
  it("defaults to beginner and omits an empty note", async () => {
    startAnonymous.mockResolvedValue(USER);
    renderWelcome();

    expect(screen.getByRole("radio", { name: /new to machine learning/i })).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: /^start$/i }));

    expect(startAnonymous).toHaveBeenCalledWith({
      mlExpertise: "beginner",
      mlExperienceNote: undefined,
    });
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
  });

  it("submits the chosen expertise and a trimmed note", async () => {
    startAnonymous.mockResolvedValue(USER);
    renderWelcome();

    await userEvent.click(
      screen.getByRole("radio", { name: /comfortable with metrics, models, preprocessing/i }),
    );
    await userEvent.type(
      screen.getByLabelText(/experience with data or machine learning/i),
      "  two years of coursework  ",
    );
    await userEvent.click(screen.getByRole("button", { name: /^start$/i }));

    expect(startAnonymous).toHaveBeenCalledWith({
      mlExpertise: "advanced",
      mlExperienceNote: "two years of coursework",
    });
  });

  it("treats a whitespace-only note as no note", async () => {
    startAnonymous.mockResolvedValue(USER);
    renderWelcome();

    await userEvent.type(
      screen.getByLabelText(/experience with data or machine learning/i),
      "   ",
    );
    await userEvent.click(screen.getByRole("button", { name: /^start$/i }));

    expect(startAnonymous).toHaveBeenCalledWith({
      mlExpertise: "beginner",
      mlExperienceNote: undefined,
    });
  });

  it("surfaces the failure message and stays put", async () => {
    startAnonymous.mockRejectedValue(new Error("The service is unavailable."));
    renderWelcome();

    await userEvent.click(screen.getByRole("button", { name: /^start$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The service is unavailable.");
    expect(screen.queryByText("dashboard page")).not.toBeInTheDocument();
  });
});
