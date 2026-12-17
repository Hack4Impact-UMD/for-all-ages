// @vitest-environment node
// sendReturningParticipantInvites callable: authorization, preview, the mail
// docs it writes, and the emails it sends through Bedrock. firebase-admin,
// firebase-functions and fetch are mocked.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, any>>,
  sends: [] as any[],
  respond: (_body: any): { status: number; body: any; headers?: Record<string, string> } => ({
    status: 200,
    body: { id: "m1", status: "sent" },
  }),
}));

vi.mock("firebase-admin", () => {
  const docRef = (path: string) => ({
    path,
    id: path.split("/").pop(),
    get: async () => ({ id: path.split("/").pop(), exists: path in h.store, data: () => h.store[path] }),
    create: async (data: any) => {
      if (path in h.store) throw { code: 6 };
      h.store[path] = data;
    },
    update: async (data: any) => {
      h.store[path] = { ...h.store[path], ...data };
    },
    delete: async () => {
      delete h.store[path];
    },
  });
  const firestore: any = () => ({
    collection: (name: string) => ({
      doc: (id: string) => docRef(`${name}/${id}`),
      get: async () => ({
        docs: Object.keys(h.store)
          .filter((k) => k.startsWith(`${name}/`))
          .map((k) => ({ id: k.split("/")[1], data: () => h.store[k] })),
      }),
    }),
    getAll: async (...refs: any[]) => Promise.all(refs.map((r) => r.get())),
  });
  firestore.FieldValue = { serverTimestamp: () => "now" };
  const mod = { initializeApp() {}, firestore, auth: () => ({}) };
  return { ...mod, default: mod };
});
vi.mock("firebase-functions/v2/https", () => {
  class HttpsError extends Error {
    constructor(public code: string, message: string, public details?: unknown) { super(message); }
  }
  return { onRequest: (fn: any) => fn, onCall: (a: any, b?: any) => b ?? a, HttpsError };
});
vi.mock("firebase-functions/params", () => ({
  defineSecret: () => ({ value: () => "test-key" }),
}));
vi.mock("busboy", () => ({ default: () => ({}) }));
vi.mock("../../functions/src/matching/src/services/upsertUser.js", () => ({ upsertFreeResponse: async () => {} }));
vi.mock("../../functions/src/matching/src/services/calculateMatchScore.js", () => ({ default: async () => ({}) }));
vi.mock("../../functions/src/matching/src/services/deleteUser.js", () => ({
  deleteUserFromPinecone: async () => {},
  deleteAllUsersFromPinecone: async () => {},
}));
vi.mock("../../functions/src/matching/src/services/matchingService", () => ({ MatchingService: class {} }));

import { sendReturningParticipantInvites } from "../../functions/src/index";

const call = (data: any, uid: string | null = "admin1") =>
  (sendReturningParticipantInvites as any)({ auth: uid ? { uid } : undefined, data });
const code = async (p: Promise<unknown>) => p.then(() => "ok", (e) => e.code);
const mailIds = () => Object.keys(h.store).filter((k) => k.startsWith("mail/"));

const ended = { toMillis: () => 1 };
const opened = { toMillis: () => 1000 };

beforeEach(() => {
  process.env.APP_URL = "https://app.test/";
  delete process.env.MAIL_MODE;
  h.sends = [];
  h.respond = () => ({ status: 200, body: { id: "m1", status: "sent" } });
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    h.sends.push({ url, auth: init.headers.Authorization, ...body });
    const r = h.respond(body);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
  });
  h.store = {
    "participants/admin1": { role: "Admin", type: "Admin", email: "admin@x.org" },
    "participants/sub1": { role: "Subadmin", type: "Admin", email: "sub@x.org" },
    "participants/r1": { email: "r1@x.org", firstName: "Rae", lastCohortEndedAt: ended },
    "participants/r2": { email: "r2@x.org", lastCohortEndedAt: ended },
    "participants/optout": { email: "o@x.org", lastCohortEndedAt: ended, emailOptOut: true },
    "participants/new": { email: "n@x.org" },
    "config/programState": { accepting_registrations: true, registrationOpenedAt: opened },
  };
});

describe("sendReturningParticipantInvites", () => {
  it("rejects unauthenticated and non-admin callers", async () => {
    expect(await code(call({ dryRun: true }, null))).toBe("unauthenticated");
    expect(await code(call({ dryRun: true }, "sub1"))).toBe("permission-denied");
    expect(await code(call({ dryRun: true }, "r1"))).toBe("permission-denied");
  });

  it("previews the recipients without writing anything", async () => {
    const res = await call({ dryRun: true });
    expect(res.recipientCount).toBe(2);
    expect(res.alreadySent).toBe(0);
    expect(res.sample.subject).toMatch(/registration is open/i);
    expect(mailIds()).toEqual([]);
  });

  it("defaults to a preview when dryRun is omitted", async () => {
    await call({});
    expect(mailIds()).toEqual([]);
  });

  it("sends one email per recipient through Bedrock and records it", async () => {
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 2, failed: 0 });
    expect(mailIds().sort()).toEqual(["mail/returning-invite-1000-r1", "mail/returning-invite-1000-r2"]);
    const mail = h.store["mail/returning-invite-1000-r1"];
    expect(mail).toMatchObject({ to: "r1@x.org", status: "sent", bedrockId: "m1", mode: "live" });

    expect(h.sends).toHaveLength(2);
    const r1 = h.sends.find((m) => m.to[0] === "r1@x.org");
    expect(r1.url).toBe("https://bedrock.umdh4i.org/v1/courier/mail/send");
    expect(r1.auth).toBe("Bearer test-key");
    expect(r1.to).toEqual(["r1@x.org"]);
    expect(r1.from).toBe("info@forallages.org");
    expect(r1.body.both.text).toContain("Hi Rae,");
    expect(r1.body.both.text).toContain("https://app.test/");
  });

  it("uses Bedrock's test mode when MAIL_MODE=test", async () => {
    process.env.MAIL_MODE = "test";
    await call({ dryRun: false });
    expect(h.sends.every((m) => m.mode === "test")).toBe(true);
  });

  it("records a rejected address and carries on", async () => {
    h.respond = (b) =>
      b.to[0] === "r1@x.org"
        ? { status: 400, body: { error: "Invalid address" } }
        : { status: 200, body: { id: "m2", status: "sent" } };
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 1, failed: 1 });
    expect(h.store["mail/returning-invite-1000-r1"]).toMatchObject({ status: "failed", error: "Invalid address" });
    // Not retried on the next run.
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 0, failed: 0 });
  });

  it("stops on a service-wide error and leaves the rest pending", async () => {
    h.respond = () => ({ status: 404, body: { error: "Sender domain not found" } });
    expect(await code(call({ dryRun: false }))).toBe("internal");
    expect(h.sends).toHaveLength(1);
    expect(mailIds()).toEqual([]);

    h.respond = () => ({ status: 200, body: { id: "m3", status: "sent" } });
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 2, failed: 0 });
  });

  it("does not email anyone twice in the same cohort", async () => {
    await call({ dryRun: false });
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 0, failed: 0 });
    expect(mailIds()).toHaveLength(2);
    expect(h.sends).toHaveLength(2);
    expect((await call({ dryRun: true })).alreadySent).toBe(2);
  });

  it("emails people again when registration is opened for a new cohort", async () => {
    await call({ dryRun: false });
    h.store["config/programState"].registrationOpenedAt = { toMillis: () => 2000 };
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 2, failed: 0 });
  });

  it("refuses to send before registration is open, but still previews", async () => {
    h.store["config/programState"] = { accepting_registrations: false };
    expect(await code(call({ dryRun: false }))).toBe("failed-precondition");
    expect((await call({ dryRun: true })).recipientCount).toBe(2);
  });

  it("fails clearly when APP_URL is missing", async () => {
    delete process.env.APP_URL;
    expect(await code(call({ dryRun: true }))).toBe("failed-precondition");
  });
});
