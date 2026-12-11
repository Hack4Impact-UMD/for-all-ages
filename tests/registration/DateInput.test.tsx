// A plain Date question (e.g. "When can you start?") must accept future
// dates; only the date-of-birth question caps the date (RegistrationNew
// passes its own max for it, see RegistrationValidation.test.tsx).
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import DateInput from "../../src/pages/Registration/Question Types/DateInput";

afterEach(cleanup);

const isoDaysFromNow = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

describe("DateInput", () => {
  it("accepts a future date when no max is given", () => {
    const { container } = render(<DateInput name="d" required={false} />);
    const input = container.querySelector<HTMLInputElement>('input[name="d"]')!;
    input.value = isoDaysFromNow(1);
    expect(input.value).toBe(isoDaysFromNow(1));
    expect(input.checkValidity()).toBe(true);
  });

  it("still enforces an explicit max", () => {
    const { container } = render(<DateInput name="d" required={false} max="2000-01-01" />);
    const input = container.querySelector<HTMLInputElement>('input[name="d"]')!;
    input.value = "2000-01-02";
    expect(input.checkValidity()).toBe(false);
  });
});
