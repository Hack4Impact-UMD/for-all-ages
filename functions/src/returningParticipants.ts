import { isAdminRole, isFullAdminRole } from "./roles";

// Who gets the "registration is open" email, and what it says. Kept free of
// Firestore calls so it can be unit tested.

/**
 * Skip profiles whose last cohort ended more than this many months ago (the
 * data-retention cutoff). null sends to every retained profile.
 */
export const RETENTION_MONTHS: number | null = null;

export interface RecipientCandidate {
  type?: unknown;
  role?: unknown;
  email?: unknown;
  firstName?: unknown;
  displayName?: unknown;
  isManualEntry?: unknown;
  hasAuthAccount?: unknown;
  participantOptIn?: unknown;
  emailOptOut?: unknown;
  lastCohortEndedAt?: { toMillis(): number } | null;
}

/** The address to email, or null if this profile shouldn't be emailed. */
export function recipientEmail(
  data: RecipientCandidate,
  now: number = Date.now(),
): string | null {
  const email = typeof data.email === "string" ? data.email.trim() : "";
  if (!email || data.emailOptOut === true) return null;

  // Already registered for the current cohort.
  if (data.type === "Participant") return null;

  // Admin-entered participants have no account to log in with.
  if (data.isManualEntry === true || data.hasAuthAccount === false) return null;

  if (isAdminRole(data.role) || data.type === "Admin") {
    // Only sub-admins who are opted in register as participants.
    const subadmin = isAdminRole(data.role) && !isFullAdminRole(data.role);
    return subadmin && data.participantOptIn === true ? email : null;
  }

  // A kept profile without lastCohortEndedAt never took part in a cohort.
  const endedAt = data.lastCohortEndedAt?.toMillis();
  if (endedAt == null) return null;

  if (RETENTION_MONTHS != null) {
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);
    if (endedAt < cutoff.getTime()) return null;
  }
  return email;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface InviteEmail {
  subject: string;
  text: string;
  html: string;
}

export function buildInviteEmail(
  data: RecipientCandidate,
  loginUrl: string,
  contactEmail: string,
): InviteEmail {
  const name =
    (typeof data.firstName === "string" && data.firstName.trim()) ||
    (typeof data.displayName === "string" && data.displayName.trim()) ||
    "";
  const greeting = name ? `Hi ${name},` : "Hi,";
  const lines = [
    "Registration is now open for the next For All Ages program.",
    "Please log in to review your saved profile and confirm your registration. Your answers from last time are already filled in.",
  ];
  const footer = `Don't want these emails? Reply to ${contactEmail} and we'll take you off the list.`;

  return {
    subject: "Registration is open for the next For All Ages program",
    text: [greeting, ...lines, `Log in: ${loginUrl}`, footer].join("\n\n"),
    html:
      `<p>${escapeHtml(greeting)}</p>` +
      lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("") +
      `<p><a href="${escapeHtml(loginUrl)}">Log in to register</a></p>` +
      `<p style="color:#666;font-size:13px">${escapeHtml(footer)}</p>`,
  };
}
