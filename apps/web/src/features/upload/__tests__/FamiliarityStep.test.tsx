/** FamiliarityStep in isolation: the overall familiarity radio question plus
 *  the optional free-text note beneath it. */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { FamiliarityStep } from "@/features/upload/FamiliarityStep";

/** The note is a separate concern from the radios; default it out of the way. */
const noteProps = { familiarityNote: "", onChangeNote: vi.fn() };

describe("FamiliarityStep", () => {
  it("renders the overall options, none checked when no answer yet", () => {
    render(<FamiliarityStep overallFamiliarity={null} onChangeOverall={vi.fn()} {...noteProps} />);

    expect(screen.getByRole("radio", { name: /I understand most/i })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /I know some, but want help/i })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: /not familiar with this dataset/i })).not.toBeChecked();
  });

  it("reflects the current answer as checked", () => {
    render(
      <FamiliarityStep
        overallFamiliarity="somewhat_familiar"
        onChangeOverall={vi.fn()}
        {...noteProps}
      />,
    );

    expect(screen.getByRole("radio", { name: /I know some, but want help/i })).toBeChecked();
  });

  it("calls onChangeOverall when an option is picked", () => {
    const onChangeOverall = vi.fn();
    render(
      <FamiliarityStep
        overallFamiliarity={null}
        onChangeOverall={onChangeOverall}
        {...noteProps}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: /I understand most/i }));
    expect(onChangeOverall).toHaveBeenCalledWith("familiar");
  });

  it("renders the optional note field, empty when unanswered", () => {
    render(
      <FamiliarityStep
        overallFamiliarity={null}
        onChangeOverall={vi.fn()}
        familiarityNote=""
        onChangeNote={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/anything you.d like to add/i)).toHaveValue("");
  });

  it("reflects the current note value", () => {
    render(
      <FamiliarityStep
        overallFamiliarity={null}
        onChangeOverall={vi.fn()}
        familiarityNote="churn_flag is new to me"
        onChangeNote={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/anything you.d like to add/i)).toHaveValue(
      "churn_flag is new to me",
    );
  });

  it("calls onChangeNote as the user types", () => {
    const onChangeNote = vi.fn();
    render(
      <FamiliarityStep
        overallFamiliarity={null}
        onChangeOverall={vi.fn()}
        familiarityNote=""
        onChangeNote={onChangeNote}
      />,
    );

    fireEvent.change(screen.getByLabelText(/anything you.d like to add/i), {
      target: { value: "I know the customer columns" },
    });
    expect(onChangeNote).toHaveBeenCalledWith("I know the customer columns");
  });

  it("caps the note at the 500 chars the backend accepts", () => {
    render(
      <FamiliarityStep
        overallFamiliarity={null}
        onChangeOverall={vi.fn()}
        familiarityNote=""
        onChangeNote={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/anything you.d like to add/i)).toHaveAttribute(
      "maxlength",
      "500",
    );
  });
});
