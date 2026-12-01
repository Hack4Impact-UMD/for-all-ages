// Builds a mailto link addressed to the sender with everyone else in BCC.
// Addresses are encoded so characters like "+" or "&" survive.
export function bccMailto(to: string, bcc: string[]): string {
  const list = bcc.filter(Boolean).map(encodeURIComponent).join(",");
  return `mailto:${encodeURIComponent(to)}?bcc=${list}`;
}

export const ADMIN_EMAIL = "info@forallages.org";

// Mailto link to the admin team, prefilled with the sender's address when known.
export function buildAdminMailto(userEmail?: string | null): string {
  const subject = encodeURIComponent("Question about my program status");
  const body = userEmail
    ? encodeURIComponent(`Hi Admin Team,\n\nThis is ${userEmail}.`)
    : "";
  return `mailto:${ADMIN_EMAIL}?subject=${subject}${body ? `&body=${body}` : ""}`;
}
