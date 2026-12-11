// @vitest-environment node
// D1 / issue #153: fetchAllParticipants must not pull the whole index in one
// query (Pinecone rejects responses over 4MB, about 500 records of 1024 floats).
// Pinecone and Firestore are faked; nothing touches the network.
import { describe, it, expect, vi, beforeEach } from "vitest";

const DIM = 1024;
// Rough bytes per record in a JSON response: ~10 chars per float.
const BYTES_PER_RECORD = DIM * 10;
const LIMIT_BYTES = 4 * 1024 * 1024;

const h = vi.hoisted(() => ({
  records: {} as Record<string, { id: string; values: number[]; metadata: Record<string, unknown> }>,
  waitlist: [] as string[],
  calls: { query: 0, list: 0, fetchSizes: [] as number[] },
}));

vi.mock("../../functions/src/matching/src/config/pinecone.config.js", () => {
  const index = {
    describeIndexStats: async () => ({ totalRecordCount: Object.keys(h.records).length }),
    query: async ({ topK, includeValues }: { topK: number; includeValues?: boolean }) => {
      h.calls.query++;
      const n = Math.min(topK, Object.keys(h.records).length);
      if (includeValues && n * 1024 * 10 > 4 * 1024 * 1024) {
        throw new Error("PineconeBadRequestError: response size exceeds 4MB limit");
      }
      return { matches: Object.values(h.records).slice(0, n) };
    },
    listPaginated: async ({ limit = 100, paginationToken }: { limit?: number; paginationToken?: string } = {}) => {
      h.calls.list++;
      const ids = Object.keys(h.records);
      const start = paginationToken ? Number(paginationToken) : 0;
      const page = ids.slice(start, start + Math.min(limit, 100));
      const next = start + page.length < ids.length ? String(start + page.length) : undefined;
      return {
        vectors: page.map((id) => ({ id })),
        pagination: next ? { next } : undefined,
        namespace: "",
      };
    },
    fetch: async (ids: string[]) => {
      h.calls.fetchSizes.push(ids.length);
      if (ids.length * 1024 * 10 > 4 * 1024 * 1024) {
        throw new Error("PineconeBadRequestError: response size exceeds 4MB limit");
      }
      const records: Record<string, unknown> = {};
      for (const id of ids) if (h.records[id]) records[id] = h.records[id];
      return { records, namespace: "" };
    },
  };
  return {
    getPineconeClient: async () => ({ index: () => index }),
    getIndexName: () => "test-index",
  };
});

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: () => ({
    collection: (name: string) => ({
      get: async () => {
        if (name !== "waitlist") throw new Error(`unexpected collection ${name}`);
        return { forEach: (cb: (d: { id: string }) => void) => h.waitlist.forEach((id) => cb({ id })) };
      },
    }),
  }),
}));

import {
  fetchAllParticipants,
  fetchParticipantsByIds,
} from "../../functions/src/matching/src/services/participantRetrieval";

function makeRecords(n: number) {
  const out: typeof h.records = {};
  for (let i = 0; i < n; i++) {
    const id = `user-${String(i).padStart(4, "0")}`;
    const values = new Array(DIM).fill(0);
    values[i % DIM] = 1;
    out[id] = { id, values, metadata: { user_type: i % 2 === 0 ? "student" : "Adult", q1: 3 } };
  }
  return out;
}

beforeEach(() => {
  h.records = makeRecords(750);
  h.waitlist = ["user-0000", "user-0001", "user-0749"];
  h.calls = { query: 0, list: 0, fetchSizes: [] };
});

describe("fetchAllParticipants with a cohort larger than one 4MB response", () => {
  it("returns every non-waitlisted participant, split by user_type, without one huge query", async () => {
    // Sanity: one 750-record response with values really would exceed the limit.
    expect(750 * BYTES_PER_RECORD).toBeGreaterThan(LIMIT_BYTES);

    const { students, seniors, excluded } = await fetchAllParticipants();

    expect(h.calls.query).toBe(0);
    expect(h.calls.list).toBeGreaterThan(1);
    expect(Math.max(...h.calls.fetchSizes) * BYTES_PER_RECORD).toBeLessThan(LIMIT_BYTES);

    expect(students.length + seniors.length).toBe(747);
    // Even indices are students: 375, minus user-0000 on the waitlist.
    expect(students).toHaveLength(374);
    // Odd indices are adults: 375, minus user-0001 and user-0749.
    expect(seniors).toHaveLength(373);
    expect(students.every((p) => p.user_type === "Student")).toBe(true);
    expect(seniors.every((p) => p.user_type === "Adult")).toBe(true);

    const all = new Set([...students, ...seniors].map((p) => p.id));
    for (const id of h.waitlist) expect(all.has(id)).toBe(false);
    expect(excluded.map((e) => e.id).sort()).toEqual([...h.waitlist].sort());
    expect(excluded.every((e) => e.reason === "Participant is on the waitlist")).toBe(true);

    const s = students.find((p) => p.id === "user-0002")!;
    expect(s.embedding).toHaveLength(DIM);
    expect(s.numericAnswers).toEqual({ q1: 3 });
  });

  it("still excludes records with an invalid embedding", async () => {
    h.records["user-0010"].values = [];
    const { students, excluded } = await fetchAllParticipants();
    expect(students.find((p) => p.id === "user-0010")).toBeUndefined();
    expect(excluded).toContainEqual({ id: "user-0010", reason: "Invalid or zero embedding vector" });
  });
});

describe("fetchParticipantsByIds", () => {
  it("fetches in batches small enough to stay under the 4MB response limit", async () => {
    const ids = Object.keys(h.records);
    const out = await fetchParticipantsByIds(ids);
    expect(out).toHaveLength(750);
    expect(Math.max(...h.calls.fetchSizes) * BYTES_PER_RECORD).toBeLessThan(LIMIT_BYTES);
  });
});
