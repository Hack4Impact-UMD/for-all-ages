// Sends email through Bedrock, Hack4Impact-UMD's shared API
// (https://bedrock.umdh4i.org, spec at /openapi.json). The sender address's
// domain must be registered to our Bedrock project and verified.

export const BEDROCK_URL = "https://bedrock.umdh4i.org";

export interface OutgoingMail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface SendOptions {
  /** "test" records the email in Bedrock without delivering it. */
  mode?: "live" | "test";
  /** How many times to retry after a 429 before giving up. */
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** What Bedrock recorded for a send. */
export interface SentMail {
  id: string;
  status: string;
  error?: string | null;
}

export class BedrockError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends one email. Retries on 429 (quota, rate limit, or sending paused)
 * after the server's Retry-After. Throws BedrockError when Bedrock refuses
 * the email or the provider does not accept it.
 */
export async function sendMail(
  apiKey: string,
  mail: OutgoingMail,
  {
    mode = "live",
    maxRetries = 3,
    fetchImpl = fetch,
    sleep = wait,
  }: SendOptions = {},
): Promise<SentMail> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(`${BEDROCK_URL}/v1/courier/mail/send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: mail.from,
        to: [mail.to],
        subject: mail.subject,
        body: { both: { html: mail.html, text: mail.text } },
        mode,
      }),
    });

    if (res.status === 429 && attempt < maxRetries) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      await sleep((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2 ** attempt) * 1000);
      continue;
    }

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new BedrockError(res.status, String(body.error ?? res.statusText));
    }
    const sent: SentMail = {
      id: String(body.id),
      status: String(body.status),
      error: (body.error as string | null | undefined) ?? null,
    };
    // A 200 records the email; "failed" means the provider did not accept it.
    if (sent.status === "failed") {
      throw new BedrockError(422, sent.error || "The mail provider rejected the email.");
    }
    return sent;
  }
}
