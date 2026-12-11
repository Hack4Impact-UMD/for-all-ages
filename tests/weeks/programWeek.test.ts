// Program week math: the current week must be the week whose date label holds
// today, and consecutive week labels must never overlap. Weeks and labels use
// calendar dates in America/New_York, like the server's currentProgramWeek
// (functions/src/index.ts), so an admin in any zone sees the server's week.
// Instants are built from New York wall-clock times, and the key cases are
// also re-run with the process in several zones, so the assertions hold (and
// catch a browser-local implementation) whatever zone the machine is in.
import { describe, it, expect, vi, afterEach } from "vitest";
import { getCurrentWeek, getWeekDateLabel, getWeekDateLabelLong } from "../../src/utils/programWeek";

const NY = "America/New_York";

// Offset of New York wall time from UTC at instant `t`, in ms.
function nyOffset(t: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NY,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(t));
  const p = (type: string) => Number(parts.find((x) => x.type === type)?.value);
  return Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute")) - t;
}

// The instant that is day `d` of month `mo` (0-based; days may overflow) at
// h:mi in New York. Hours used here avoid the 2am DST gap.
function nyInstant(y: number, mo: number, d: number, h = 12, mi = 0): Date {
  const wall = Date.UTC(y, mo, d, h, mi);
  let t = wall - nyOffset(wall);
  t = wall - nyOffset(t);
  return new Date(t);
}

const nyShort = (d: Date) => d.toLocaleDateString("en-US", { timeZone: NY, month: "short", day: "numeric" });

// The label of a week whose first New York day is (y, mo, d).
const nyLabel = (y: number, mo: number, d: number) =>
  `${nyShort(nyInstant(y, mo, d))} - ${nyShort(nyInstant(y, mo, d + 6))}`;

const ZONES = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "America/New_York"];

// Run `fn` with the process in zone `tz` (Node re-reads TZ when it changes).
function inZone(tz: string, fn: () => void) {
  const original = process.env.TZ;
  process.env.TZ = tz;
  try {
    fn();
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("getCurrentWeek", () => {
  it("returns the week whose label contains today (start mid-afternoon, now next week's morning)", () => {
    // Start Wed 3pm, now the following Wed 10am (New York): less than 7*24h
    // have passed, but today is the first day of week 2's label.
    const start = nyInstant(2026, 3, 15, 15, 0).toISOString();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(nyInstant(2026, 3, 22, 10, 0));

    const week = getCurrentWeek(start, 20);
    expect(week).toBe(2);
    expect(getWeekDateLabel(start, week)).toBe("Apr 22 - Apr 28");
  });

  it("counts New York calendar days across the DST change, whatever the browser's zone", () => {
    // Start Oct 26 00:30 New York (EDT). DST ends Nov 1. 2026-11-02T04:30Z is
    // Nov 1 23:30 New York (EST): still week 1 there, though a full 7*24h has
    // passed and it is already Nov 2 in UTC and Tokyo (and the start is Oct 25
    // in Los Angeles).
    const start = "2026-10-26T04:30:00.000Z";
    for (const tz of ZONES) {
      inZone(tz, () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-11-02T04:30:00Z"));
        expect({ tz, week: getCurrentWeek(start, 20) }).toEqual({ tz, week: 1 });
        vi.setSystemTime(new Date("2026-11-02T05:30:00Z")); // Nov 2 00:30 New York
        expect({ tz, week: getCurrentWeek(start, 20) }).toEqual({ tz, week: 2 });
        vi.useRealTimers();
      });
    }
  });

  it("a late-evening New York start counts from its New York day, not the UTC one", () => {
    // 2026-10-26T03:30Z is Oct 25 23:30 New York (already Oct 26 in UTC/Tokyo).
    const start = "2026-10-26T03:30:00.000Z";
    for (const tz of ZONES) {
      inZone(tz, () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(nyInstant(2026, 10, 1, 9, 0)); // Nov 1 9am New York
        expect({ tz, week: getCurrentWeek(start, 20) }).toEqual({ tz, week: 2 });
        vi.useRealTimers();
      });
    }
  });

  it("holds for many start/now pairs across a year", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let s = 0; s < 365; s += 7) {
      for (const hour of [0, 23]) {
        const start = nyInstant(2026, 0, 1 + s, hour, 30).toISOString();
        for (const offsetDays of [0, 3, 6, 7, 13, 14, 20, 21, 50]) {
          for (const nowHour of [0, 9, 23]) {
            vi.setSystemTime(nyInstant(2026, 0, 1 + s + offsetDays, nowHour, 15));
            const week = getCurrentWeek(start, 20);
            const expected = Math.floor(offsetDays / 7) + 1;
            expect({ start, offsetDays, nowHour, week }).toEqual({ start, offsetDays, nowHour, week: expected });
            expect(getWeekDateLabel(start, week)).toBe(nyLabel(2026, 0, 1 + s + (expected - 1) * 7));
          }
        }
      }
    }
  });

  it("clamps to 1 before the start and to numWeeks after the end", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = nyInstant(2026, 3, 15, 15, 0).toISOString();
    vi.setSystemTime(nyInstant(2026, 3, 10, 12, 0));
    expect(getCurrentWeek(start, 5)).toBe(1);
    vi.setSystemTime(nyInstant(2026, 8, 10, 12, 0));
    expect(getCurrentWeek(start, 5)).toBe(5);
  });

  it("treats a missing or malformed start date as week 1", () => {
    expect(getCurrentWeek(null, 20)).toBe(1);
    expect(getCurrentWeek("not a date", 20)).toBe(1);
  });

  // C6: after End Program the old startDate stays with started=false.
  it("treats a program that is not started as week 1, even with an old startDate", () => {
    // 73*24h back is 72-74 New York calendar days whatever DST does: week 11.
    const old = new Date(Date.now() - 73 * 24 * 60 * 60 * 1000).toISOString();
    expect(getCurrentWeek(old, 20)).toBe(11);
    expect(getCurrentWeek(old, 20, false)).toBe(1);
    expect(getCurrentWeek(old, 20, true)).toBe(11);
  });
});

describe("week labels", () => {
  it("never overlap and leave no gap between consecutive weeks, all year", () => {
    for (let s = 0; s < 366; s += 2) {
      for (const hour of [0, 23]) {
        const start = nyInstant(2026, 0, 1 + s, hour, 30).toISOString();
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

  it("shows New York dates across the DST change, whatever the browser's zone", () => {
    // 2026-10-26T04:30Z is Oct 26 00:30 in New York (Oct 25 in Los Angeles).
    // 2026-10-26T03:30Z is Oct 25 23:30 in New York (Oct 26 in UTC/Tokyo).
    for (const tz of ZONES) {
      inZone(tz, () => {
        expect({ tz, label: getWeekDateLabel("2026-10-26T04:30:00.000Z", 1) }).toEqual({ tz, label: "Oct 26 - Nov 1" });
        expect({ tz, label: getWeekDateLabel("2026-10-26T04:30:00.000Z", 2) }).toEqual({ tz, label: "Nov 2 - Nov 8" });
        expect({ tz, label: getWeekDateLabel("2026-10-26T03:30:00.000Z", 1) }).toEqual({ tz, label: "Oct 25 - Oct 31" });
        expect({ tz, label: getWeekDateLabel("2026-10-26T03:30:00.000Z", 2) }).toEqual({ tz, label: "Nov 1 - Nov 7" });
      });
    }
  });

  it("long label uses the same New York calendar days", () => {
    for (const tz of ZONES) {
      inZone(tz, () => {
        expect({ tz, label: getWeekDateLabelLong("2026-10-26T04:30:00.000Z", 2) }).toEqual({
          tz,
          label: "November 2nd - November 8th",
        });
        expect({ tz, label: getWeekDateLabelLong("2026-10-26T03:30:00.000Z", 1) }).toEqual({
          tz,
          label: "October 25th - October 31st",
        });
      });
    }
  });

  it("falls back for a missing or malformed start date", () => {
    expect(getWeekDateLabel(null, 3)).toBe("Week 3");
    expect(getWeekDateLabel("not a date", 3)).toBe("Week 3");
    expect(getWeekDateLabelLong(undefined, 3)).toBe("");
    expect(getWeekDateLabelLong("not a date", 3)).toBe("");
  });
});
