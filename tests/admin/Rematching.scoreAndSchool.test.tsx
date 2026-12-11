// Rematching page: the saved similarity must belong to the pair being saved
// (D2), and the student's school comes from participants.school (D3).
// Firestore and the score endpoint are faked; nothing touches the network.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, screen, cleanup, waitFor, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

type Doc = { id: string; data: Record<string, unknown> };

const h = vi.hoisted(() => ({
  collections: {} as Record<string, Array<{ id: string; data: Record<string, unknown> }>>,
  scores: {} as Record<string, () => Promise<unknown>>,
  saved: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../src/auth/AuthProvider", () => ({
  useAuth: () => ({ programState: { matches_final: false }, programStateLoading: false }),
}));

vi.mock("../../src/firebase", () => ({
  auth: { currentUser: null },
  db: {},
  getUser: async () => ({ displayName: "Admin" }),
  computeMatchScore: ({ uid1, uid2 }: { uid1: string; uid2: string }) => {
    const f = h.scores[`${uid1}:${uid2}`];
    return f ? f() : Promise.reject(new Error("no score"));
  },
}));

vi.mock("firebase/firestore", () => {
  const snap = (name: string, docs: Doc[]) => ({
    docs: docs.map((d) => ({ id: d.id, data: () => d.data, ref: { path: `${name}/${d.id}` } })),
    forEach(cb: (d: { id: string; data: () => unknown }) => void) {
      this.docs.forEach(cb);
    },
  });
  return {
    collection: (_db: unknown, name: string) => ({ name }),
    doc: (parent: { name?: string }, ...path: string[]) => ({
      path: parent?.name ? `${parent.name}/${path[0] ?? "new"}` : path.join("/"),
    }),
    getDoc: async () => ({ exists: () => false, data: () => undefined }),
    getDocs: async (ref: { name: string }) => snap(ref.name, h.collections[ref.name] ?? []),
    increment: (n: number) => ({ inc: n }),
    runTransaction: async (_db: unknown, fn: (t: unknown) => Promise<unknown>) =>
      fn({
        get: async (ref: { path: string }) => ({ exists: () => false, ref, id: ref.path }),
        delete: () => {},
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          if (ref.path.startsWith("matches/")) h.saved.push(data);
        },
      }),
  };
});

import Rematching from "../../src/pages/Rematching/Rematching";

const score = (pct: number) => () =>
  Promise.resolve({ finalPercentage: pct, frqScore: 0.9, quantScore: 0.9, finalScore: pct / 100, confidence: "high" });
const never = () => new Promise(() => {});
const fail = () => Promise.reject(new Error("score failed"));

beforeEach(() => {
  h.saved = [];
  h.collections = {
    matches: [],
    FormResponse: [],
    waitlist: [],
    participants: [
      { id: "S", data: { user_type: "Student", displayName: "Sam Student", school: "Towson University", university: "University of Maryland" } },
      { id: "A1", data: { user_type: "Adult", displayName: "Alex One" } },
      { id: "A2", data: { user_type: "Adult", displayName: "Avery Two" } },
    ],
  };
  h.scores = { "S:A1": score(92), "S:A2": never };
});
afterEach(cleanup);

async function renderPage() {
  render(
    <MemoryRouter>
      <Rematching />
    </MemoryRouter>,
  );
  await screen.findByText("Sam Student");
}

const confirmButton = () => screen.getByText("Confirm Match").closest("button") as HTMLButtonElement;

describe("Rematching confirm uses the score of the selected pair (D2)", () => {
  it("does not save the previous pair's score while the new pair's score is loading", async () => {
    await renderPage();
    fireEvent.click(screen.getByText("Sam Student"));
    fireEvent.click(screen.getByText("Alex One"));
    await screen.findByText("92%");

    fireEvent.click(screen.getByText("Avery Two"));
    await act(async () => {});

    fireEvent.click(confirmButton());
    await act(async () => {});
    expect(h.saved).toEqual([]);
    expect(confirmButton().disabled).toBe(true);
    // The 92% belonged to Sam and Alex; it must not stay on screen for Avery.
    expect(screen.queryByText("92%")).toBeNull();
  });

  it("saves a null similarity, not the previous pair's, when the new pair's score fails", async () => {
    h.scores["S:A2"] = fail;
    await renderPage();
    fireEvent.click(screen.getByText("Sam Student"));
    fireEvent.click(screen.getByText("Alex One"));
    await screen.findByText("92%");

    fireEvent.click(screen.getByText("Avery Two"));
    await screen.findByText(/score failed/);

    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    await waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0]).toMatchObject({ participant1_id: "S", participant2_id: "A2", similarity: null });
    expect(screen.queryByText("92%")).toBeNull();
  });

  it("saves the selected pair's own score", async () => {
    await renderPage();
    fireEvent.click(screen.getByText("Sam Student"));
    fireEvent.click(screen.getByText("Alex One"));
    await screen.findByText("92%");
    fireEvent.click(confirmButton());
    await waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0]).toMatchObject({ participant1_id: "S", participant2_id: "A1", similarity: 92 });
  });
});

describe("Rematching score loader", () => {
  it("clears 'Calculating match...' when the pair is cleared before its score arrives", async () => {
    await renderPage();
    fireEvent.click(screen.getByText("Sam Student"));
    fireEvent.click(screen.getByText("Avery Two")); // this score never resolves
    await screen.findByText("Calculating match...");

    fireEvent.click(screen.getByText("Find a Different Match"));
    await act(async () => {});
    expect(screen.queryByText("Calculating match...")).toBeNull();
  });
});

describe("Rematching shows the student's school (D3)", () => {
  it("reads participants.school, not the sub-admin university field", async () => {
    await renderPage();
    expect(screen.getByText("Towson University")).toBeTruthy();
    expect(screen.queryByText("University of Maryland")).toBeNull();
  });

  it("falls back to university only when school is missing", async () => {
    h.collections.participants[0].data = { user_type: "Student", displayName: "Sam Student", university: "Legacy U" };
    await renderPage();
    expect(screen.getByText("Legacy U")).toBeTruthy();
  });

  it("reads school for waitlisted students too", async () => {
    h.collections.waitlist = [{ id: "W", data: { uid: "W" } }];
    h.collections.participants.push({
      id: "W",
      data: { user_type: "Student", displayName: "Wren Waitlist", school: "Morgan State", university: "University of Maryland" },
    });
    await renderPage();
    const toggles = screen.getAllByRole("checkbox");
    fireEvent.click(toggles[0]);
    await screen.findByText("Wren Waitlist");
    expect(screen.getByText("Morgan State")).toBeTruthy();
    expect(screen.queryByText("University of Maryland")).toBeNull();
  });
});
