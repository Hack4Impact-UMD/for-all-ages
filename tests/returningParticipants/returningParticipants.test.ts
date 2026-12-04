// @vitest-environment node
// Who is emailed when registration opens, and what the email says.
import { describe, it, expect, vi } from "vitest";

// roles.ts imports firebase-admin, which these pure helpers never use.
vi.mock("firebase-admin", () => ({}));
import {
  buildInviteEmail,
  recipientEmail,
} from "../../functions/src/returningParticipants";

const ended = { toMillis: () => Date.parse("2026-05-01") };
const returning = { email: "a@x.org", lastCohortEndedAt: ended };

describe("recipientEmail", () => {
  it("includes a retained profile that took part in a cohort", () => {
    expect(recipientEmail(returning)).toBe("a@x.org");
  });

  it("skips profiles that never took part, or are already registered", () => {
    expect(recipientEmail({ email: "a@x.org" })).toBeNull();
    expect(recipientEmail({ ...returning, type: "Participant" })).toBeNull();
  });

  it("skips opted-out profiles and ones without an email", () => {
    expect(recipientEmail({ ...returning, emailOptOut: true })).toBeNull();
    expect(recipientEmail({ ...returning, email: "  " })).toBeNull();
    expect(recipientEmail({ lastCohortEndedAt: ended })).toBeNull();
  });

  it("skips profiles an admin entered by hand", () => {
    expect(recipientEmail({ ...returning, isManualEntry: true })).toBeNull();
    expect(recipientEmail({ ...returning, hasAuthAccount: false })).toBeNull();
  });

  it("skips admins and sub-admins who aren't opted in", () => {
    expect(recipientEmail({ ...returning, role: "Admin" })).toBeNull();
    expect(recipientEmail({ ...returning, role: "Subadmin" })).toBeNull();
    expect(
      recipientEmail({ ...returning, role: "Admin", participantOptIn: true }),
    ).toBeNull();
  });

  it("includes opted-in sub-admins who haven't registered yet", () => {
    const subadmin = {
      email: "s@x.org",
      role: "Subadmin",
      type: "Admin",
      participantOptIn: true,
    };
    expect(recipientEmail(subadmin)).toBe("s@x.org");
    expect(recipientEmail({ ...subadmin, type: "Participant" })).toBeNull();
  });
});

describe("buildInviteEmail", () => {
  it("greets by first name and links to the login page", () => {
    const mail = buildInviteEmail(
      { firstName: "Sam" },
      "https://app.test/",
      "info@x.org",
    );
    expect(mail.text).toContain("Hi Sam,");
    expect(mail.text).toContain("https://app.test/");
    expect(mail.text).toContain("info@x.org");
    expect(mail.html).toContain('href="https://app.test/"');
  });

  it("escapes the name in the HTML body", () => {
    const mail = buildInviteEmail(
      { firstName: "<b>Sam</b>" },
      "https://app.test/",
      "info@x.org",
    );
    expect(mail.html).not.toContain("<b>Sam</b>");
    expect(mail.html).toContain("&lt;b&gt;Sam&lt;/b&gt;");
  });
});
