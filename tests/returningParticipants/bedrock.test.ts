// @vitest-environment node
// sendMail: request shape, 429 retries, and error handling.
import { describe, it, expect } from "vitest";
import { BedrockError, sendMail } from "../../functions/src/bedrock";

const mail = { from: "info@forallages.org", to: "a@x.org", subject: "S", html: "<p>h</p>", text: "h" };
const reply = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers });

function fakeFetch(...responses: Response[]) {
  const calls: any[] = [];
  const impl = (async (url: string, init: any) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) });
    return responses.shift()!;
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const noSleep = async () => {};

describe("sendMail", () => {
  it("posts one email with both bodies and returns Bedrock's record", async () => {
    const f = fakeFetch(reply(200, { id: "e1", status: "sent" }));
    const res = await sendMail("k", mail, { fetchImpl: f.impl, mode: "test" });
    expect(res).toEqual({ id: "e1", status: "sent", error: null });
    expect(f.calls[0].headers.Authorization).toBe("Bearer k");
    expect(f.calls[0].body).toEqual({
      from: "info@forallages.org",
      to: ["a@x.org"],
      subject: "S",
      body: { both: { html: "<p>h</p>", text: "h" } },
      mode: "test",
    });
  });

  it("waits Retry-After seconds and retries on 429", async () => {
    const waits: number[] = [];
    const f = fakeFetch(reply(429, { error: "slow down" }, { "Retry-After": "2" }), reply(200, { id: "e2", status: "sent" }));
    const res = await sendMail("k", mail, { fetchImpl: f.impl, sleep: async (ms) => void waits.push(ms) });
    expect(res.id).toBe("e2");
    expect(waits).toEqual([2000]);
  });

  it("gives up after maxRetries 429s", async () => {
    const f = fakeFetch(reply(429, { error: "quota" }), reply(429, { error: "quota" }));
    await expect(sendMail("k", mail, { fetchImpl: f.impl, sleep: noSleep, maxRetries: 1 })).rejects.toMatchObject({
      status: 429,
      message: "quota",
    });
  });

  it("throws Bedrock's error for a refused request", async () => {
    const f = fakeFetch(reply(404, { error: "Sender domain not found" }));
    const err = await sendMail("k", mail, { fetchImpl: f.impl }).catch((e) => e);
    expect(err).toBeInstanceOf(BedrockError);
    expect(err).toMatchObject({ status: 404, message: "Sender domain not found" });
  });

  it("treats a recorded 'failed' status as a rejection", async () => {
    const f = fakeFetch(reply(200, { id: "e3", status: "failed", error: "MessageRejected" }));
    await expect(sendMail("k", mail, { fetchImpl: f.impl })).rejects.toMatchObject({ status: 422, message: "MessageRejected" });
  });
});
