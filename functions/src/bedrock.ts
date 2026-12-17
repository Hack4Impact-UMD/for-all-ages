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
  /** Epoch ms. A 429 whose wait would end after this is not retried. */
  deadline?: number;
  /** Abort a request that has not answered after this long. */
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** What Bedrock recorded for a send. */
export interface SentMail {
  id: string;
  status: string;
}

export class BedrockError extends Error {
  constructor(
    /** HTTP status, or 0 when no response arrived. */
    public status: number,
    message: string,
    /**
     * True when the email may have been sent anyway: the request failed in
     * transit, Bedrock or a gateway errored (5xx), or the reply was unreadable.
     * Bedrock has no idempotency key, so such a send must not be retried
     * blindly.
     */
    public uncertain = false,
  ) {
    super(message);
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Sends one email. Retries on 429 (quota, rate limit, or sending paused)
 * after the server's Retry-After, unless that would pass the deadline.
 * Throws BedrockError when the email is refused or its outcome is unknown.
 */
export async function sendMail(
  apiKey: string,
  mail: OutgoingMail,
  {
    mode = "live",
    maxRetries = 3,
    deadline = Infinity,
    requestTimeoutMs = 30_000,
    fetchImpl = fetch,
    sleep = wait,
    now = Date.now,
  }: SendOptions = {},
): Promise<SentMail> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(`${BEDROCK_URL}/v1/courier/mail/send`, {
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
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new BedrockError(0, `No response from the mail service (${reason}).`, true);
    }

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2 ** attempt) * 1000;
      if (attempt < maxRetries && now() + waitMs < deadline) {
        await res.body?.cancel();
        await sleep(waitMs);
        continue;
      }
    }

    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const message = String(body?.error ?? (res.statusText || `HTTP ${res.status}`));
      throw new BedrockError(res.status, message, res.status >= 500);
    }
    if (!body || typeof body.id !== "string" || typeof body.status !== "string") {
      throw new BedrockError(res.status, "The mail service sent an unreadable reply.", true);
    }
    // A 200 records the email; "failed" means the provider did not accept it.
    if (body.status === "failed") {
      throw new BedrockError(422, String(body.error || "The mail provider rejected the email."));
    }
    return { id: body.id, status: body.status };
  }
}
