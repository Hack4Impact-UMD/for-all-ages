// RecapPage: a slow load for the previously selected week must not replace the
// newly selected week's logs (C5); the check-in chart must follow the selected
// week even when the weekday number doesn't change (C5 memo deps); and an ended
// program must not show the old cohort's week as current (C6).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pending: {} as Record<number, Array<(v: unknown) => void>>,
  auth: { programState: null as unknown },
}));

vi.mock("recharts", () => {
  const Box = ({ children }: { children?: unknown }) => children ?? null;
  return {
    PieChart: Box, Pie: Box, Cell: () => null, BarChart: Box, Bar: () => null,
    XAxis: () => null, YAxis: () => null, ResponsiveContainer: Box,
  };
});
vi.mock("../../src/auth/AuthProvider", () => ({ useAuth: () => h.auth }));
vi.mock("../../src/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, name: string) => ({ name }),
  where: (_f: string, _op: string, value: unknown) => ({ value }),
  query: (col: { name: string }, w: { value: unknown }) => ({ col: col.name, week: w.value }),
  doc: () => ({}),
  getDoc: async () => ({ exists: () => false, data: () => ({}) }),
  getDocs: (q: { name?: string; col?: string; week?: number }) => {
    if (q.name === "matches") {
      const m = { participant1_id: "a", participant2_id: "b" };
      return Promise.resolve({ docs: [{ id: "m1", data: () => m }] });
    }
    return new Promise((resolve) => { (h.pending[q.week as number] ??= []).push(resolve); });
  },
}));

import RecapPage from "../../src/pages/Recap/RecapPage";

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const resolveLogs = (week: number, logs: Array<Record<string, unknown>>) =>
  act(async () => {
    const snap = { docs: logs.map((l, i) => ({ id: `${week}_${i}`, data: () => l })) };
    (h.pending[week] ?? []).splice(0).forEach((r) => r(snap));
  });
const startDaysAgo = (now: Date, days: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12, 0).toISOString();

beforeEach(() => {
  h.pending = {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RecapPage week switching", () => {
  it("shows the newly selected week's logs when the previous week's load finishes last", async () => {
    h.auth = { programState: { started: true, startDate: startDaysAgo(new Date(), 15), numWeeks: 5 } };
    render(<RecapPage />);
    await flush();
    expect(screen.getByText("Week 3 Recaps")).toBeTruthy();
    expect(h.pending[3]).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Select Week:"), { target: { value: "1" } });
    await flush();
    expect(screen.getByText("Week 1 Recaps")).toBeTruthy();

    await resolveLogs(1, [{ uid: "a", week: 1, duration: 12, rating: 5, concerns: "week one concern" }]);
    await flush();
    await resolveLogs(3, [{ uid: "a", week: 3, duration: 3, rating: 1, concerns: "week three concern" }]);
    await flush();

    expect(screen.getByText("week one concern")).toBeTruthy();
    expect(screen.queryByText("week three concern")).toBeNull();
  });

  it("clears the check-in chart when moving to a future week on a Monday", async () => {
    // On Monday the current week and a future week both give todayWeekday 1.
    const monday = new Date(2026, 11, 7, 10, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(monday);
    h.auth = { programState: { started: true, startDate: startDaysAgo(monday, 15), numWeeks: 5 } };
    render(<RecapPage />);
    await flush();
    await resolveLogs(3, [{ uid: "a", week: 3, duration: 12, rating: 5, concerns: "" }]);
    await flush();
    expect(screen.getByText(/^Checked In - /)).toBeTruthy();

    // Week 4 hasn't happened yet; its logs are still loading.
    fireEvent.change(screen.getByLabelText("Select Week:"), { target: { value: "4" } });
    await flush();
    expect(screen.getByText("Week 4 Recaps")).toBeTruthy();
    expect(screen.queryByText(/^Checked In - /)).toBeNull();
  });

  it("doesn't treat the old cohort's last week as current after End Program", async () => {
    h.auth = { programState: { started: false, startDate: startDaysAgo(new Date(), 70), numWeeks: 20 } };
    render(<RecapPage />);
    await flush();
    expect(screen.getByText("Week 1 Recaps")).toBeTruthy();
  });

  it("doesn't show the previous week's logs while the next week loads", async () => {
    h.auth = { programState: { started: true, startDate: startDaysAgo(new Date(), 15), numWeeks: 5 } };
    render(<RecapPage />);
    await flush();
    await resolveLogs(3, [{ uid: "a", week: 3, duration: 3, rating: 1, concerns: "week three concern" }]);
    await flush();
    expect(screen.getByText("week three concern")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Select Week:"), { target: { value: "1" } });
    await flush();
    expect(screen.getByText("Week 1 Recaps")).toBeTruthy();
    expect(screen.queryByText("week three concern")).toBeNull();
  });
});
