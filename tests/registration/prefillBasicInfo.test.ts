// @vitest-environment node
// Only the actual name/email inputs are "basic info" (saved on the
// participant doc). Other questions that merely mention email, like a
// Dropdown "Can we email you updates?", are normal answers: saved to
// FormResponse and prefilled from it, never with the participant's email.
import { describe, it, expect } from "vitest";
import {
  buildPrefill,
  isBasicInfoQuestion,
  isEmailQuestion,
  isDisplayNameQuestion,
  questionSnapshot,
} from "../../src/pages/Registration/prefill";
import type { Form, Question, Questions } from "../../src/types";

const q = (overrides: Partial<Question>): Question => ({
  type: "short_input",
  title: "Hobbies",
  required: false,
  matchable: false,
  ...overrides,
});

const participant = {
  displayName: "Ada Lovelace",
  email: "ada@example.com",
};

describe("basic info detection", () => {
  it("still treats the free-text email and name inputs as basic info", () => {
    for (const title of ["Email", "Email address", "Your email"]) {
      expect(isEmailQuestion(q({ title })), title).toBe(true);
      expect(isBasicInfoQuestion(q({ title })), title).toBe(true);
    }
    expect(isDisplayNameQuestion(q({ title: "Name" }))).toBe(true);
    expect(isDisplayNameQuestion(q({ title: "Display name" }))).toBe(true);
  });

  it("does not treat an option question that mentions email as the email field", () => {
    const optIn = q({
      type: "Dropdown",
      title: "Can we email you updates?",
      options: ["Yes", "No"],
    });
    expect(isEmailQuestion(optIn)).toBe(false);
    expect(isBasicInfoQuestion(optIn)).toBe(false);
    expect(isBasicInfoQuestion(q({ type: "Radio", title: "Email or phone?", options: ["Email", "Phone"] }))).toBe(false);
    expect(isBasicInfoQuestion(q({ type: "multiple", title: "Name your favourite teas", options: ["Green"] }))).toBe(false);
    // A text block (no input) is not a field at all.
    expect(isBasicInfoQuestion(q({ type: "text", title: "Email us with questions" }))).toBe(false);
  });

  it("does not treat a free-text question that only mentions email as the participant's email", () => {
    for (const title of [
      "Emergency contact email",
      "Emergency contact's email address",
      "Parent/guardian email",
      "School email (if different)",
      "Who should we email in an emergency?",
    ]) {
      expect(isEmailQuestion(q({ title })), title).toBe(false);
      expect(isBasicInfoQuestion(q({ title })), title).toBe(false);
    }
    // The participant's own email field, in the wordings forms use.
    for (const title of [
      "E-mail",
      "  email address  ",
      "Your email address:",
      "What is your email?",
      "What is your email address?",
      "What's your email address?",
    ]) {
      expect(isEmailQuestion(q({ title })), title).toBe(true);
    }
  });

  it("prefills an emergency contact email from its saved answer, not the participant's email", () => {
    const emergency = q({ type: "short_input", title: "Emergency contact email" });
    const form: Form = {
      sections: [{ questions: [q({ title: "Email" }), emergency] }],
    };
    const saved: Questions[] = [
      { title: emergency.title, type: "short_input", answer: "kin@example.com", ...questionSnapshot(emergency) },
    ];
    expect(buildPrefill(form, saved, participant)).toEqual({
      s0_q0: { kind: "text", value: "ada@example.com" },
      s0_q1: { kind: "text", value: "kin@example.com" },
    });
  });

  it("prefills an email opt-in Dropdown from its saved answer, not the participant's email", () => {
    const optIn = q({
      type: "Dropdown",
      title: "Can we email you updates?",
      options: ["Yes", "No"],
    });
    const form: Form = {
      sections: [{ questions: [q({ title: "Email" }), optIn] }],
    };
    const saved: Questions[] = [
      { title: optIn.title, type: "Dropdown", answer: "No", ...questionSnapshot(optIn) },
    ];
    expect(buildPrefill(form, saved, participant)).toEqual({
      s0_q0: { kind: "text", value: "ada@example.com" },
      s0_q1: { kind: "text", value: "No" },
    });
  });
});
