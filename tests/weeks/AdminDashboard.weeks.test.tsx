// AdminDashboard: a slow getWeek for the initial week 1 must not replace the
// current week's data (C4), and a program that has ended (started=false with
// the old startDate kept) must not show the old cohort's week as current (C6).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pending: {} as Record<number, Array<(v: unknown) => void>>,
  holdWeeks: true,
  emit: null as null | ((s: unknown) => void),
}));

vi.mock("../../src/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: () => ({}),
  getDoc: async () => ({ exists: () => false, data: () => ({}) }),
}));
vi.mock("../../src/services/matches", () => ({
  getAllMatches: async () => [{ id: "m1", participant1_id: "a", participant2_id: "b" }],
}));
vi.mock("../../src/services/weeks", () => ({
  getWeek: (n: number) => {
    if (!h.holdWeeks) return Promise.resolve({ week: n, calls: [] });
    return new Promise((resolve) => { (h.pending[n] ??= []).push(resolve); });
  },
}));
vi.mock("../../src/services/programState", () => ({
  subscribeToProgramState: (cb: (s: unknown) => void) => {
    h.emit = cb;
    return () => {};
  },
}));
vi.mock("../../src/pages/Dashboard/components/PopUpWindow/CallLogModal", () => ({ default: () => null }));

import AdminDashboard from "../../src/pages/Dashboard/AdminDashboard";

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
const resolveWeek = (n: number, calls: string[]) =>
  act(async () => {
    (h.pending[n] ?? []).splice(0).forEach((r) => r({ week: n, calls }));
  });

beforeEach(() => {
  h.pending = {};
  h.holdWeeks = true;
  h.emit = null;
});
afterEach(cleanup);

describe("AdminDashboard selected week", () => {
  it("shows the current week's calls when the initial week 1 load finishes last", async () => {
    render(<AdminDashboard />);
    await flush();
    // Week 3 is current (15 days in).
    await act(async () => {
      h.emit!({ started: true, matches_final: true, startDate: daysAgo(15), numWeeks: 5 });
    });
    await flush();
    expect(h.pending[3]?.length).toBeGreaterThan(0);

    // Week 3: m1 has no log. Week 1: m1 logged.
    await resolveWeek(3, []);
    await flush();
    await resolveWeek(1, ["m1"]);
    await flush();
    for (const n of [2, 4, 5]) await resolveWeek(n, []);
    await flush();

    expect(screen.getAllByText("Week 3").length).toBeGreaterThan(0);
    expect(screen.getByText("Ongoing")).toBeTruthy();
    expect(screen.getByText("Not Submitted")).toBeTruthy();
    expect(screen.queryByText("Submitted")).toBeNull();
  });

  it("doesn't treat the old cohort's last week as current after End Program", async () => {
    h.holdWeeks = false;
    render(<AdminDashboard />);
    await flush();
    await act(async () => {
      h.emit!({ started: false, matches_final: false, startDate: daysAgo(70), numWeeks: 20 });
    });
    await flush();

    expect(screen.getByRole("heading", { level: 3, name: "Week 1" })).toBeTruthy();
    expect(screen.queryByText("Week 11", { selector: "h3" })).toBeNull();
  });

  it("doesn't date the weeks of an ended program with the old cohort's dates", async () => {
    h.holdWeeks = false;
    const { container } = render(<AdminDashboard />);
    await flush();
    await act(async () => {
      h.emit!({ started: false, matches_final: false, startDate: daysAgo(70), numWeeks: 20 });
    });
    await flush();

    const text = container.textContent ?? "";
    // getWeekDateLabel gives "Apr 19 - Apr 25"; the long form "April 5th - April 11th".
    expect(text).not.toMatch(/[A-Z][a-z]{2} \d{1,2} - [A-Z][a-z]{2} \d{1,2}/);
    expect(text).not.toMatch(/[A-Z][a-z]+ \d{1,2}(st|nd|rd|th) - /);
  });

  it("keeps the real week count's progress when the 20-week default load finishes last", async () => {
    const { container } = render(<AdminDashboard />);
    await flush();
    // Loads started before programState arrives use the 20-week default.
    const stale = new Set(Object.values(h.pending).flat());
    // 22 weeks in, so week 23 of 25 is current; m1 logged a call in week 21.
    await act(async () => {
      h.emit!({ started: true, matches_final: true, startDate: daysAgo(22 * 7 + 1), numWeeks: 25 });
    });
    await flush();
    const settle = (onlyStale: boolean) =>
      act(async () => {
        for (const [n, rs] of Object.entries(h.pending)) {
          for (const r of rs.filter((x) => stale.has(x) === onlyStale)) {
            r({ week: Number(n), calls: Number(n) === 21 ? ["m1"] : [] });
          }
        }
      });
    await settle(false);
    await flush();
    await settle(true);
    await flush();

    expect(container.querySelectorAll('[class*="blockGreen"]')).toHaveLength(1);
  });
});
