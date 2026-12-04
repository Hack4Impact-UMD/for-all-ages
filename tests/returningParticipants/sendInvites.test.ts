// @vitest-environment node
// sendReturningParticipantInvites callable: authorization, preview, and the
// mail docs it writes. firebase-admin and firebase-functions are mocked.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, any>>,
}));

vi.mock("firebase-admin", () => {
  const docRef = (path: string) => ({
    path,
    id: path.split("/").pop(),
    get: async () => ({ id: path.split("/").pop(), exists: path in h.store, data: () => h.store[path] }),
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
    bulkWriter: () => ({
      create: async (ref: any, data: any) => {
        if (ref.path in h.store) throw { code: 6 };
        h.store[ref.path] = data;
      },
      close: async () => {},
    }),
  });
  const mod = { initializeApp() {}, firestore, auth: () => ({}) };
  return { ...mod, default: mod };
});
vi.mock("firebase-functions/v2/https", () => {
  class HttpsError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  return { onRequest: (fn: any) => fn, onCall: (fn: any) => fn, HttpsError };
});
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

  it("writes one mail doc per recipient with the login link", async () => {
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 2 });
    expect(mailIds().sort()).toEqual(["mail/returning-invite-1000-r1", "mail/returning-invite-1000-r2"]);
    const mail = h.store["mail/returning-invite-1000-r1"];
    expect(mail.to).toBe("r1@x.org");
    expect(mail.message.text).toContain("Hi Rae,");
    expect(mail.message.text).toContain("https://app.test/");
  });

  it("does not email anyone twice in the same cohort", async () => {
    await call({ dryRun: false });
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 0 });
    expect(mailIds()).toHaveLength(2);
    expect((await call({ dryRun: true })).alreadySent).toBe(2);
  });

  it("emails people again when registration is opened for a new cohort", async () => {
    await call({ dryRun: false });
    h.store["config/programState"].registrationOpenedAt = { toMillis: () => 2000 };
    expect(await call({ dryRun: false })).toEqual({ recipientCount: 2, sent: 2 });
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
