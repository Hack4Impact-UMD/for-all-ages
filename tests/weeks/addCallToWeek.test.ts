// addCallToWeek: two logs for different matches submitted at once in a week
// with no weeks/{n} doc yet must both end up in calls.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, unknown>>,
  pendingReads: [] as Array<() => void>,
  readsToHold: 0,
}));

vi.mock("../../src/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => {
  type Union = { __op: "union"; values: unknown[] };
  const isUnion = (v: unknown): v is Union => (v as Union | null)?.__op === "union";
  const apply = (path: string, data: Record<string, unknown>, merge: boolean) => {
    const prev = h.store[path] ?? {};
    const next: Record<string, unknown> = merge ? { ...prev } : {};
    for (const [k, v] of Object.entries(data)) {
      if (isUnion(v)) {
        const old = prev[k];
        const base: unknown[] = merge && Array.isArray(old) ? old : [];
        next[k] = [...base, ...v.values.filter((x) => !base.includes(x))];
      } else next[k] = v;
    }
    h.store[path] = next;
  };
  return {
    doc: (_db: unknown, col: string, id: string) => ({ path: `${col}/${id}` }),
    collection: () => ({}),
    query: () => ({}),
    where: () => ({}),
    getDocs: async () => ({ docs: [] }),
    // Reads are held until `readsToHold` of them are waiting, so both callers
    // see "missing" before either one writes.
    getDoc: (ref: { path: string }) =>
      new Promise((resolve) => {
        h.pendingReads.push(() => {
          const data = h.store[ref.path];
          resolve({ exists: () => data !== undefined, data: () => data });
        });
        if (h.pendingReads.length >= h.readsToHold) {
          const ready = h.pendingReads.splice(0);
          ready.forEach((r) => r());
        }
      }),
    setDoc: async (ref: { path: string }, data: Record<string, unknown>, opts?: { merge?: boolean }) =>
      apply(ref.path, data, !!opts?.merge),
    updateDoc: async (ref: { path: string }, data: Record<string, unknown>) => {
      if (!(ref.path in h.store)) throw new Error("not-found");
      apply(ref.path, data, true);
    },
    arrayUnion: (...values: unknown[]) => ({ __op: "union", values }),
  };
});

import { addCallToWeek } from "../../src/services/weeks";

beforeEach(() => {
  h.store = {};
  h.pendingReads = [];
  h.readsToHold = 1;
});

describe("addCallToWeek", () => {
  it("keeps both matches when two first-of-week logs race", async () => {
    h.readsToHold = 2;
    await Promise.all([addCallToWeek(4, "matchA"), addCallToWeek(4, "matchB")]);
    expect(h.store["weeks/4"].week).toBe(4);
    expect([...(h.store["weeks/4"].calls as string[])].sort()).toEqual(["matchA", "matchB"]);
  });

  it("adds to an existing week without dropping other calls", async () => {
    h.store["weeks/2"] = { week: 2, calls: ["matchA"] };
    await addCallToWeek(2, "matchB");
    await addCallToWeek(2, "matchB");
    expect(h.store["weeks/2"]).toEqual({ week: 2, calls: ["matchA", "matchB"] });
  });

  it("creates the week doc when missing", async () => {
    await addCallToWeek(1, "matchA");
    expect(h.store["weeks/1"]).toEqual({ week: 1, calls: ["matchA"] });
  });
});
