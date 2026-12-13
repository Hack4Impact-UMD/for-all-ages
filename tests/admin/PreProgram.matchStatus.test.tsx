// Matching table (PreProgram): status changes roll back when Firestore
// rejects them (D4), auto-approval decides from the stored rounded score on
// every path (D5), and docs with no status use the saved threshold (D6).
// Firestore and the Firebase helpers are faked; nothing touches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, screen, cleanup, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, Record<string, unknown>>>,
  programState: null as null | Record<string, unknown>,
  emitProgramState: null as null | ((s: unknown) => void),
  settingsProps: null as null | { onThresholdChange?: (t: number) => Promise<void> },
  updateDocError: null as null | Error,
  deleteDocError: null as null | Error,
  batchSets: [] as Array<Record<string, unknown>>,
  batchUpdates: [] as Array<{ path: string; data: Record<string, unknown> }>,
  matchAllResult: [] as unknown[],
  nextId: 0,
  // When set, each read of "matches" waits until the test releases it.
  deferMatchReads: false,
  pendingMatchReads: [] as Array<() => void>,
  // When set, deleteDoc waits until the test settles it.
  deferDelete: false,
  pendingDelete: null as null | { resolve: () => void; reject: (e: Error) => void },
  // When set, getUser (the approving admin's name) waits on it.
  userGate: null as null | Promise<void>,
}));

vi.mock("../../src/firebase", () => ({
  auth: { currentUser: { uid: "admin" } },
  db: {},
  clearMatchingIndex: vi.fn(),
  getUser: async () => {
    if (h.userGate) await h.userGate;
    return { displayName: "Admin A" };
  },
  getUserOrNull: async (uid: string) => {
    const d = h.store.participants?.[uid];
    return d ? { ...d, userUid: uid } : null;
  },
  matchAll: async () => ({ result: { matches: h.matchAllResult } }),
}));

vi.mock("../../src/services/programState", () => ({
  subscribeToProgramState: (cb: (s: unknown) => void) => {
    h.emitProgramState = cb;
    cb(h.programState);
    return () => {};
  },
  startProgram: vi.fn(),
  finalizeMatches: vi.fn(),
  unfinalizeMatches: vi.fn(),
}));

vi.mock("../../src/pages/PreProgram/SettingsPopup", () => ({
  default: (props: { onThresholdChange?: (t: number) => Promise<void> }) => {
    h.settingsProps = props;
    return null;
  },
}));
vi.mock("../../src/pages/Dashboard/components/ParticipantInfoPopup/ParticipantInfoPopup", () => ({
  default: () => null,
}));

vi.mock("firebase/firestore", () => {
  const split = (path: string) => {
    const [col, id] = path.split("/");
    return { col, id };
  };
  const snap = (name: string) => {
    const docs = Object.entries(h.store[name] ?? {}).map(([id, data]) => ({
      id,
      data: () => data,
      ref: { path: `${name}/${id}` },
    }));
    return { empty: docs.length === 0, size: docs.length, docs, forEach: (cb: (d: unknown) => void) => docs.forEach(cb) };
  };
  const write = (path: string, data: Record<string, unknown>, merge: boolean) => {
    const { col, id } = split(path);
    h.store[col] = h.store[col] ?? {};
    h.store[col][id] = merge ? { ...(h.store[col][id] ?? {}), ...data } : data;
  };
  return {
    collection: (_db: unknown, name: string) => ({ name }),
    doc: (parent: { name?: string }, ...rest: string[]) =>
      parent?.name
        ? { path: `${parent.name}/${rest[0] ?? `new${++h.nextId}`}` }
        : { path: rest.join("/") },
    query: (ref: { name: string }) => ref,
    where: () => ({}),
    getDocs: (ref: { name: string }) =>
      ref.name === "matches" && h.deferMatchReads
        ? new Promise((resolve) => h.pendingMatchReads.push(() => resolve(snap(ref.name))))
        : Promise.resolve(snap(ref.name)),
    updateDoc: async (ref: { path: string }, data: Record<string, unknown>) => {
      if (h.updateDocError) throw h.updateDocError;
      write(ref.path, data, true);
    },
    deleteDoc: async (ref: { path: string }) => {
      if (h.deferDelete) {
        await new Promise<void>((resolve, reject) => {
          h.pendingDelete = { resolve, reject };
        });
      }
      if (h.deleteDocError) throw h.deleteDocError;
      const { col, id } = split(ref.path);
      delete h.store[col]?.[id];
    },
    setDoc: async () => {},
    serverTimestamp: () => "TS",
    arrayUnion: (...v: unknown[]) => v,
    deleteField: () => undefined,
    writeBatch: () => {
      const staged: Array<() => void> = [];
      return {
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          h.batchSets.push(data);
          staged.push(() => write(ref.path, data, false));
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          h.batchUpdates.push({ path: ref.path, data });
          staged.push(() => write(ref.path, data, true));
        },
        delete: (ref: { path: string }) =>
          staged.push(() => {
            const { col, id } = split(ref.path);
            delete h.store[col]?.[id];
          }),
        commit: async () => staged.forEach((s) => s()),
      };
    },
  };
});

import PreProgram from "../../src/pages/PreProgram/PreProgram";

const baseProgram = {
  started: false,
  matches_final: false,
  maxParticipants: 20,
  currentParticipants: 4,
  numWeeks: 8,
  autoApprovalThreshold: 80,
  accepting_registrations: false,
};

beforeEach(() => {
  h.nextId = 0;
  h.deferMatchReads = false;
  h.pendingMatchReads = [];
  h.deferDelete = false;
  h.pendingDelete = null;
  h.userGate = null;
  h.updateDocError = null;
  h.deleteDocError = null;
  h.batchSets = [];
  h.batchUpdates = [];
  h.matchAllResult = [];
  h.programState = { ...baseProgram };
  h.store = {
    participants: {
      s1: { displayName: "Sam Student", user_type: "student" },
      a1: { displayName: "Ada Adult", user_type: "adult" },
    },
    matches: {
      m1: { participant1_id: "s1", participant2_id: "a1", similarity: 70, status: "pending", approvedBy: "" },
    },
    waitlist: {},
  };
});
afterEach(cleanup);

async function renderPage() {
  render(
    <MemoryRouter>
      <PreProgram />
    </MemoryRouter>,
  );
  await screen.findByText("Sam Student");
}

const statusSelect = () => screen.getByDisplayValue(/Pending|Approved/) as HTMLSelectElement;

describe("status changes roll back when the write fails (D4)", () => {
  it("restores the previous status when updateDoc rejects", async () => {
    h.updateDocError = new Error("permission-denied");
    await renderPage();
    expect(statusSelect().value).toBe("Pending");

    fireEvent.change(statusSelect(), { target: { value: "Approved" } });
    await screen.findByText("Failed to update match status.");

    expect(statusSelect().value).toBe("Pending");
    expect(screen.queryByText("Admin A")).toBeNull();
    expect(h.store.matches.m1.status).toBe("pending");
  });

  it("puts the pair back when deleteDoc rejects on Separate", async () => {
    h.deleteDocError = new Error("permission-denied");
    await renderPage();

    fireEvent.change(statusSelect(), { target: { value: "Separate" } });
    await screen.findByText("Failed to update match status.");

    expect(screen.queryAllByText("No match yet")).toHaveLength(0);
    expect(statusSelect().value).toBe("Pending");
    expect(h.store.matches.m1).toBeDefined();
  });

  it("doesn't show the pair twice when the table reloaded before the failed Separate rolls back", async () => {
    h.deferDelete = true;
    await renderPage();

    fireEvent.change(statusSelect(), { target: { value: "Separate" } });
    await waitFor(() => expect(h.pendingDelete).not.toBeNull());
    expect(screen.queryAllByText("No match yet")).toHaveLength(2);

    // The table reloads while the delete is in flight; the match doc is still
    // there, so the pair comes back from Firestore.
    act(() => h.emitProgramState!({ ...baseProgram, autoApprovalThreshold: 70 }));
    await waitFor(() => expect(screen.queryAllByText("No match yet")).toHaveLength(0));
    expect(screen.getAllByText("Sam Student")).toHaveLength(1);

    await act(async () => h.pendingDelete!.reject(new Error("permission-denied")));
    await screen.findByText("Failed to update match status.");

    expect(screen.getAllByText("Sam Student")).toHaveLength(1);
    expect(screen.getAllByText("Ada Adult")).toHaveLength(1);
    expect(screen.queryAllByText("No match yet")).toHaveLength(0);
    expect(h.store.matches.m1).toBeDefined();
  });

  it("doesn't undo another row's change made while an approval looks up the admin's name", async () => {
    h.store.participants.s2 = { displayName: "Sky Student", user_type: "student" };
    h.store.participants.a2 = { displayName: "Bo Adult", user_type: "adult" };
    h.store.matches.m2 = { participant1_id: "s2", participant2_id: "a2", similarity: 90, status: "approved", approvedBy: "Admin A" };
    let releaseUser!: () => void;
    h.userGate = new Promise((r) => { releaseUser = r; });
    await renderPage();
    await screen.findByText("Sky Student");

    // Approve m1: waits on getUser.
    fireEvent.change(screen.getByDisplayValue("Pending"), { target: { value: "Approved" } });
    // Meanwhile set m2 back to Pending.
    fireEvent.change(screen.getByDisplayValue("Approved"), { target: { value: "Pending" } });
    await waitFor(() => expect(h.store.matches.m2.status).toBe("pending"));

    await act(async () => releaseUser());
    await waitFor(() => expect(h.store.matches.m1.status).toBe("approved"));

    // Each row shows what Firestore has.
    expect(screen.getAllByDisplayValue("Approved")).toHaveLength(1);
    expect(screen.getAllByDisplayValue("Pending")).toHaveLength(1);
  });

  it("keeps the change when the write succeeds", async () => {
    await renderPage();
    fireEvent.change(statusSelect(), { target: { value: "Approved" } });
    await screen.findByText("Match marked as Approved successfully.");
    expect(statusSelect().value).toBe("Approved");
    expect(h.store.matches.m1).toMatchObject({ status: "approved", approvedBy: "Admin A", manual: true });
  });
});

describe("auto-approval uses the stored rounded score everywhere (D5)", () => {
  it("Create Matches approves a 0.795 score at an 80% threshold, since it is stored and shown as 80", async () => {
    h.store.matches = {};
    h.matchAllResult = [
      { studentId: "s1", seniorId: "a1", scores: { frqScore: 0.8, quantScore: 0.8, finalScore: 0.795 }, confidence: "high", rank: 1 },
    ];
    await renderPage();
    fireEvent.click(screen.getByText("Create Matches"));
    await waitFor(() => expect(h.batchSets).toHaveLength(1));
    expect(h.batchSets[0]).toMatchObject({ similarity: 80, status: "approved", approvedBy: "Auto-Approved" });
  });

  it("a later threshold save agrees with Create Matches and doesn't flip the stored match", async () => {
    h.store.matches = {};
    h.matchAllResult = [
      { studentId: "s1", seniorId: "a1", scores: { frqScore: 0.8, quantScore: 0.8, finalScore: 0.795 }, confidence: "high", rank: 1 },
    ];
    await renderPage();
    fireEvent.click(screen.getByText("Create Matches"));
    await waitFor(() => expect(h.batchSets).toHaveLength(1));
    const statusAfterCreate = h.batchSets[0].status;

    await act(async () => {
      await h.settingsProps!.onThresholdChange!(80);
    });
    expect(h.batchUpdates).toEqual([]);
    expect(Object.values(h.store.matches)[0].status).toBe(statusAfterCreate);
  });

  it("threshold save approves at or above the threshold and leaves the rest pending", async () => {
    h.store.matches = {
      m1: { participant1_id: "s1", participant2_id: "a1", similarity: 80, status: "pending", approvedBy: "" },
      m2: { participant1_id: "x", participant2_id: "y", similarity: 79, status: "approved", approvedBy: "Auto-Approved" },
    };
    await renderPage();
    await act(async () => {
      await h.settingsProps!.onThresholdChange!(80);
    });
    expect(h.store.matches.m1).toMatchObject({ status: "approved", approvedBy: "Auto-Approved" });
    expect(h.store.matches.m2).toMatchObject({ status: "pending", approvedBy: "" });
  });
});

describe("docs with no status use the saved threshold (D6)", () => {
  it("approves a 75% match with no status when the threshold is 70", async () => {
    h.programState = { ...baseProgram, autoApprovalThreshold: 70 };
    h.store.matches = { m1: { participant1_id: "s1", participant2_id: "a1", similarity: 75 } };
    await renderPage();
    await waitFor(() => expect(statusSelect().value).toBe("Approved"));
  });

  it("re-reads when the threshold arrives after the first load", async () => {
    h.programState = null;
    h.store.matches = { m1: { participant1_id: "s1", participant2_id: "a1", similarity: 75 } };
    await renderPage();
    expect(statusSelect().value).toBe("Pending");
    act(() => h.emitProgramState!({ ...baseProgram, autoApprovalThreshold: 70 }));
    await waitFor(() => expect(statusSelect().value).toBe("Approved"));
  });

  it("ignores the default-threshold load when it finishes after the saved-threshold load", async () => {
    h.programState = null;
    h.deferMatchReads = true;
    h.store.matches = { m1: { participant1_id: "s1", participant2_id: "a1", similarity: 75 } };
    render(
      <MemoryRouter>
        <PreProgram />
      </MemoryRouter>,
    );
    // First load (default 80% threshold) is waiting on its matches read.
    await waitFor(() => expect(h.pendingMatchReads).toHaveLength(1));
    // The saved 70% threshold arrives and starts a second load.
    act(() => h.emitProgramState!({ ...baseProgram, autoApprovalThreshold: 70 }));
    await waitFor(() => expect(h.pendingMatchReads).toHaveLength(2));

    // The newer load finishes first...
    await act(async () => h.pendingMatchReads[1]());
    await screen.findByText("Sam Student");
    await waitFor(() => expect(statusSelect().value).toBe("Approved"));

    // ...and the older one finishes last; its result must not win.
    await act(async () => h.pendingMatchReads[0]());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(statusSelect().value).toBe("Approved");
  });
});
