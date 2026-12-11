// @vitest-environment node
// getCampusRoster's currentWeek: counted in whole America/New_York calendar
// days from the start date's day, the same rule as src/utils/programWeek.ts.
// firebase-admin and firebase-functions are mocked; nothing touches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("firebase-admin", () => {
  const FieldValue = {
    delete: () => ({ __op: "delete" }),
    increment: (n: number) => ({ __op: "inc", n }),
    serverTimestamp: () => ({ __op: "ts" }),
  };
  const docRef = (path: string) => ({
    path,
    id: path.split("/").pop(),
    get: async () => ({ exists: path in h.store, data: () => h.store[path] }),
  });
  const firestore = Object.assign(() => ({
    collection: (name: string) => ({
      doc: (id: string) => docRef(`${name}/${id}`),
      // No campus students in these tests: every query is empty.
      where: () => ({ get: async () => ({ docs: [] }) }),
    }),
    doc: (path: string) => docRef(path),
    getAll: async () => [],
  }), { FieldValue });
  const mod = { initializeApp() {}, firestore, auth: () => ({}) };
  return { ...mod, default: mod };
});
vi.mock("firebase-functions/v2/https", () => {
  class HttpsError extends Error {
    constructor(public code: string, message: string) { super(message); }
  }
  const passThrough = <T,>(fn: T) => fn;
  return { onRequest: passThrough, onCall: passThrough, HttpsError };
});
vi.mock("busboy", () => ({ default: () => ({}) }));
vi.mock("../../functions/src/matching/src/services/upsertUser.js", () => ({ upsertFreeResponse: async () => {} }));
vi.mock("../../functions/src/matching/src/services/calculateMatchScore.js", () => ({ default: async () => ({}) }));
vi.mock("../../functions/src/matching/src/services/deleteUser.js", () => ({
  deleteUserFromPinecone: async () => {},
  deleteAllUsersFromPinecone: async () => {},
}));
vi.mock("../../functions/src/matching/src/services/matchingService", () => ({ MatchingService: class {} }));

import { getCampusRoster } from "../../functions/src/index";

async function weekAt(startDate: string, now: string, extra: Record<string, unknown> = {}) {
  h.store["config/programState"] = { started: true, startDate, numWeeks: 20, ...extra };
  vi.setSystemTime(new Date(now));
  // onCall is mocked to return the handler itself.
  const handler = getCampusRoster as unknown as (req: unknown) => Promise<{ currentWeek: number }>;
  const res = await handler({ auth: { uid: "admin1" }, data: { university: "UMD" } });
  return res.currentWeek;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.store = { "participants/admin1": { role: "Admin", type: "Admin" } };
});
afterEach(() => {
  vi.useRealTimers();
});

describe("getCampusRoster currentWeek", () => {
  it("is week 2 on the first New York calendar day of week 2, before 7*24h have passed", async () => {
    // Start Wed Apr 15 3pm EDT; now Wed Apr 22 10am EDT.
    expect(await weekAt("2026-04-15T19:00:00Z", "2026-04-22T14:00:00Z")).toBe(2);
  });

  it("uses the New York date of the start, not UTC (late-evening start)", async () => {
    // Start Tue Apr 14 11:30pm EDT (Apr 15 UTC); now Tue Apr 21 8am EDT.
    expect(await weekAt("2026-04-15T03:30:00Z", "2026-04-21T12:00:00Z")).toBe(2);
  });

  it("is still week 1 late on day 7 across the DST change", async () => {
    // Start Mon Oct 26 00:30 EDT; now Sun Nov 1 23:45 EST (day 6).
    expect(await weekAt("2026-10-26T04:30:00Z", "2026-11-02T04:45:00Z")).toBe(1);
    // Mon Nov 2 00:15 EST is day 7: week 2.
    expect(await weekAt("2026-10-26T04:30:00Z", "2026-11-02T05:15:00Z")).toBe(2);
  });

  it("clamps, and stays 0 when the program is not started", async () => {
    expect(await weekAt("2026-04-15T19:00:00Z", "2026-04-10T14:00:00Z")).toBe(1);
    expect(await weekAt("2026-04-15T19:00:00Z", "2027-04-10T14:00:00Z")).toBe(20);
    expect(await weekAt("2026-04-15T19:00:00Z", "2026-06-10T14:00:00Z", { started: false })).toBe(0);
    expect(await weekAt("garbage", "2026-06-10T14:00:00Z")).toBe(1);
  });
});
