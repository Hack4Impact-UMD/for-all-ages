// Program week math: the current week must be the week whose date label holds
// today, and consecutive week labels must never overlap. Times are built from
// local calendar parts so the assertions hold in any time zone.
import { describe, it, expect, vi, afterEach } from "vitest";
import { getCurrentWeek, getWeekDateLabel, getWeekDateLabelLong } from "../../src/utils/programWeek";

const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// The label a week starting `k` days before today would have, for k = 0..6.
function labelsContainingToday(now: Date): string[] {
  return Array.from({ length: 7 }, (_, k) => `${fmt(addDays(now, -k))} - ${fmt(addDays(now, 6 - k))}`);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("getCurrentWeek", () => {
  it("returns the week whose label contains today (start mid-afternoon, now next week's morning)", () => {
    // Start Wed 3pm, now the following Wed 10am: less than 7*24h have passed,
    // but today is the first day of week 2's label.
    const start = new Date(2026, 3, 15, 15, 0);
    const now = new Date(2026, 3, 22, 10, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);

    const week = getCurrentWeek(start.toISOString(), 20);
    expect(labelsContainingToday(now)).toContain(getWeekDateLabel(start.toISOString(), week));
    expect(week).toBe(2);
  });

  it("holds for many start/now pairs across a year", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let s = 0; s < 365; s += 7) {
      for (const hour of [0, 23]) {
        const start = new Date(2026, 0, 1 + s, hour, 30);
        for (const offsetDays of [0, 3, 6, 7, 13, 14, 20, 21, 50]) {
          for (const nowHour of [0, 9, 23]) {
            const now = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offsetDays, nowHour, 15);
            vi.setSystemTime(now);
            const week = getCurrentWeek(start.toISOString(), 20);
            expect(week).toBe(Math.floor(offsetDays / 7) + 1);
            expect(labelsContainingToday(now)).toContain(getWeekDateLabel(start.toISOString(), week));
          }
        }
      }
    }
  });

  it("clamps to 1 before the start and to numWeeks after the end", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date(2026, 3, 15, 15, 0);
    vi.setSystemTime(new Date(2026, 3, 10, 12, 0));
    expect(getCurrentWeek(start.toISOString(), 5)).toBe(1);
    vi.setSystemTime(new Date(2026, 8, 10, 12, 0));
    expect(getCurrentWeek(start.toISOString(), 5)).toBe(5);
  });

  it("treats a missing or malformed start date as week 1", () => {
    expect(getCurrentWeek(null, 20)).toBe(1);
    expect(getCurrentWeek("not a date", 20)).toBe(1);
  });

  // C6: after End Program the old startDate stays with started=false.
  it("treats a program that is not started as week 1, even with an old startDate", () => {
    const old = new Date(Date.now() - 70 * 24 * 60 * 60 * 1000).toISOString();
    expect(getCurrentWeek(old, 20)).toBe(11);
    expect(getCurrentWeek(old, 20, false)).toBe(1);
    expect(getCurrentWeek(old, 20, true)).toBe(11);
  });
});

describe("week labels", () => {
  it("never overlap and leave no gap between consecutive weeks, all year", () => {
    for (let s = 0; s < 366; s += 2) {
      for (const hour of [0, 23]) {
        const start = new Date(2026, 0, 1 + s, hour, 30).toISOString();
        for (let w = 1; w < 10; w++) {
          const [, thisEnd] = getWeekDateLabel(start, w).split(" - ");
          const [nextStart] = getWeekDateLabel(start, w + 1).split(" - ");
          const endDate = new Date(`${thisEnd}, 2026`);
          const startDate = new Date(`${nextStart}, 2026`);
          // Year roll-over makes the parsed year wrong; only compare day gaps
          // within the same parsed year.
          if (endDate.getMonth() === 11 && startDate.getMonth() === 0) continue;
          const gap = Math.round((startDate.getTime() - endDate.getTime()) / 86400000);
          expect({ start, w, gap }).toEqual({ start, w, gap: 1 });
        }
      }
    }
  });

  it("uses calendar days across the DST change (America/New_York case)", () => {
    // 2026-10-26T04:30Z is Oct 26 00:30 in New York; DST ends Nov 1.
    const start = "2026-10-26T04:30:00.000Z";
    const s = new Date(start);
    const week1 = getWeekDateLabel(start, 1);
    const week2 = getWeekDateLabel(start, 2);
    expect(week1).toBe(`${fmt(s)} - ${fmt(addDays(s, 6))}`);
    expect(week2).toBe(`${fmt(addDays(s, 7))} - ${fmt(addDays(s, 13))}`);
  });

  it("long label uses the same calendar days", () => {
    const start = "2026-10-26T04:30:00.000Z";
    const s = new Date(start);
    const long = getWeekDateLabelLong(start, 2);
    const startDay = addDays(s, 7);
    const endDay = addDays(s, 13);
    expect(long.startsWith(startDay.toLocaleDateString("en-US", { month: "long" }))).toBe(true);
    expect(long).toContain(` - ${endDay.toLocaleDateString("en-US", { month: "long" })}`);
    expect(long).toMatch(new RegExp(` ${endDay.getDate()}(st|nd|rd|th)$`));
  });
});
