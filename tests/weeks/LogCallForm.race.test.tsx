// LogCallForm: a slow load or save for an earlier week must not land on the
// week now shown (UserDashboard starts at week 1, then jumps to the current one).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const h = vi.hoisted(() => ({
  logLoads: {} as Record<number, Array<{ resolve: (v: unknown) => void }>>,
  holdLogs: true,
  submit: null as null | { resolve: () => void; promise: Promise<void> },
  submitLog: vi.fn(),
}));

const auth = vi.hoisted(() => ({ user: { uid: "u1" } }));
vi.mock("../../src/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../../src/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: () => ({}),
  getDoc: async () => ({ exists: () => true, data: () => ({ displayName: "Pat" }) }),
}));
vi.mock("../../src/services/matches", () => ({
  getMatchesByParticipant: async () => [{ id: "m1", participant1_id: "u1", participant2_id: "u2" }],
  getPartnerId: () => "u2",
}));
vi.mock("../../src/services/logs", () => ({
  getLogForParticipantWeek: (_uid: string, week: number) => {
    if (!h.holdLogs) return Promise.resolve(null);
    return new Promise((resolve) => {
      (h.logLoads[week] ??= []).push({ resolve });
    });
  },
  submitLog: (...args: unknown[]) => {
    h.submitLog(...args);
    return h.submit!.promise;
  },
}));

import LogCallForm from "../../src/pages/Dashboard/components/LogCallForm/LogCallForm";

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const durationInput = () => screen.getByRole("spinbutton") as HTMLInputElement;

beforeEach(() => {
  h.logLoads = {};
  h.holdLogs = true;
  h.submitLog.mockReset();
  const d = deferred<void>();
  h.submit = { resolve: () => d.resolve(), promise: d.promise };
});
afterEach(cleanup);

describe("LogCallForm week switching", () => {
  it("shows the newer week's log when the older week's load finishes last", async () => {
    const { rerender } = render(<LogCallForm weekNumber={1} />);
    await flush();
    rerender(<LogCallForm weekNumber={3} />);
    await flush();
    expect(h.logLoads[1]).toHaveLength(1);
    expect(h.logLoads[3]).toHaveLength(1);

    await act(async () => { h.logLoads[3][0].resolve({ week: 3, uid: "u1", duration: 30, rating: 4, concerns: "" }); });
    await flush();
    await act(async () => { h.logLoads[1][0].resolve({ week: 1, uid: "u1", duration: 10, rating: 2, concerns: "old" }); });
    await flush();

    expect(screen.getByText("Call Log - Week 3")).toBeTruthy();
    expect(durationInput().value).toBe("30");
  });

  it("doesn't mark the newer week saved when an older week's save finishes", async () => {
    h.holdLogs = false;
    const onSuccess = vi.fn();
    const { rerender } = render(<LogCallForm weekNumber={3} onSuccess={onSuccess} />);
    await flush();

    fireEvent.change(durationInput(), { target: { value: "25" } });
    fireEvent.click(screen.getAllByText("★")[3]);
    fireEvent.click(screen.getByText("Submit Log"));
    expect(h.submitLog).toHaveBeenCalledWith(expect.objectContaining({ week: 3, duration: 25, rating: 4 }), "m1");

    rerender(<LogCallForm weekNumber={4} onSuccess={onSuccess} />);
    await flush();
    expect(screen.getByText("Call Log - Week 4")).toBeTruthy();

    await act(async () => { h.submit!.resolve(); });
    await flush();

    // Week 4 has no log: it stays editable and shows no success message.
    expect(screen.getByText("Submit Log")).toBeTruthy();
    expect(screen.queryByText("Edit Log")).toBeNull();
    expect(screen.queryByText("Call log saved successfully!")).toBeNull();
    // The parent is told which week was saved, not the week now shown.
    expect(onSuccess).toHaveBeenCalledWith(3);
  });

  it("leaves another week's form usable while one week saves", async () => {
    h.holdLogs = false;
    const { rerender } = render(<LogCallForm weekNumber={3} />);
    await flush();
    fireEvent.change(durationInput(), { target: { value: "25" } });
    fireEvent.click(screen.getAllByText("★")[3]);
    fireEvent.click(screen.getByText("Submit Log"));

    rerender(<LogCallForm weekNumber={4} />);
    await flush();
    expect(screen.queryByText("Saving...")).toBeNull();
    expect(durationInput().disabled).toBe(false);
  });

  it("shows the saved values when the user leaves and returns to the week before its save finishes", async () => {
    h.holdLogs = false;
    const { rerender } = render(<LogCallForm weekNumber={3} />);
    await flush();
    fireEvent.change(durationInput(), { target: { value: "25" } });
    fireEvent.click(screen.getAllByText("★")[3]);
    fireEvent.click(screen.getByText("Submit Log"));

    rerender(<LogCallForm weekNumber={4} />);
    await flush();
    // Back to week 3: its reload reads no log yet, since the save hasn't landed.
    rerender(<LogCallForm weekNumber={3} />);
    await flush();

    await act(async () => { h.submit!.resolve(); });
    await flush();

    expect(screen.getByText("Call log saved successfully!")).toBeTruthy();
    expect(durationInput().value).toBe("25");
  });
});
