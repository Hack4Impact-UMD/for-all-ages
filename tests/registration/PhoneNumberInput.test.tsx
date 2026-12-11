// A required phone question must not be submittable blank. The visible tel
// inputs are what the participant fills in; the hidden inputs carry the
// clean digits but are skipped by constraint validation.
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import PhoneNumberInput from "../../src/pages/Registration/PhoneNumberInput";

afterEach(cleanup);

const renderInForm = (required: boolean, defaultValue?: string) =>
  render(
    <form>
      <PhoneNumberInput name="s0_q0" required={required} defaultValue={defaultValue} />
    </form>,
  );

describe("PhoneNumberInput required", () => {
  it("makes the form invalid when a required phone is left blank", () => {
    const { container } = renderInForm(true);
    const form = container.querySelector("form")!;
    expect(form.checkValidity()).toBe(false);
  });

  it("is valid once both numbers are filled in", () => {
    const { container } = renderInForm(true);
    const [phone, confirm] = container.querySelectorAll<HTMLInputElement>('input[type="tel"]');
    fireEvent.change(phone, { target: { value: "3015550100" } });
    fireEvent.change(confirm, { target: { value: "3015550100" } });
    expect(container.querySelector("form")!.checkValidity()).toBe(true);
  });

  it("is valid when prefilled", () => {
    const { container } = renderInForm(true, "3015550100");
    expect(container.querySelector("form")!.checkValidity()).toBe(true);
  });

  it("an optional phone may stay blank", () => {
    const { container } = renderInForm(false);
    expect(container.querySelector("form")!.checkValidity()).toBe(true);
  });
});
