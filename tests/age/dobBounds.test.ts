// @vitest-environment node
// The DOB picker's min/max (yearsAgo, programToday) must come from the same
// New York "today" that computeAge uses, so the picker never offers a date the
// age check then rejects, or blocks one it would accept, in any browser zone.
import { describe, it, expect, vi, afterEach } from "vitest";
import * as age from "../../src/utils/age";
import { MAX_AGE, MIN_AGE, computeAge, yearsAgo } from "../../src/utils/age";

const ZONES = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "America/New_York"];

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

const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};

// YYYY-MM-DD one calendar day later.
const nextDay = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

afterEach(() => {
  vi.useRealTimers();
});

describe("DOB picker bounds use the New York date", () => {
  // 2026-12-12T01:00Z: Dec 11 8pm in New York, already Dec 12 in UTC/Tokyo.
  // 2026-12-11T06:00Z: Dec 11 1am in New York, still Dec 10 in Los Angeles.
  const cases = [
    { iso: "2026-12-12T01:00:00Z", today: "2026-12-11" },
    { iso: "2026-12-11T06:00:00Z", today: "2026-12-11" },
  ];

  it("yearsAgo counts back from New York's today in every browser zone", () => {
    for (const tz of ZONES) {
      inZone(tz, () => {
        for (const { iso, today } of cases) {
          at(iso);
          const year = Number(today.slice(0, 4));
          const md = today.slice(4);
          expect({ tz, iso, value: yearsAgo(0) }).toEqual({ tz, iso, value: today });
          expect({ tz, iso, value: yearsAgo(MIN_AGE) }).toEqual({ tz, iso, value: `${year - MIN_AGE}${md}` });
          expect({ tz, iso, value: yearsAgo(MAX_AGE) }).toEqual({ tz, iso, value: `${year - MAX_AGE}${md}` });
          vi.useRealTimers();
        }
      });
    }
  });

  it("programToday (manual-entry max) is New York's today in every browser zone", () => {
    for (const tz of ZONES) {
      inZone(tz, () => {
        for (const { iso, today } of cases) {
          at(iso);
          expect({ tz, iso, value: age.programToday() }).toEqual({ tz, iso, value: today });
          vi.useRealTimers();
        }
      });
    }
  });

  it("the picker's bounds agree with computeAge at the edges", () => {
    for (const tz of ZONES) {
      inZone(tz, () => {
        for (const { iso } of cases) {
          at(iso);
          const max = yearsAgo(MIN_AGE);
          const min = yearsAgo(MAX_AGE);
          expect({ tz, iso, age: computeAge(max) }).toEqual({ tz, iso, age: MIN_AGE });
          expect({ tz, iso, age: computeAge(nextDay(max)) }).toEqual({ tz, iso, age: MIN_AGE - 1 });
          expect({ tz, iso, age: computeAge(min) }).toEqual({ tz, iso, age: MAX_AGE });
          // Manual entry: today is allowed (age 0), tomorrow is a future date.
          expect({ tz, iso, age: computeAge(age.programToday()) }).toEqual({ tz, iso, age: 0 });
          expect(computeAge(nextDay(age.programToday()))!).toBeLessThan(0);
          vi.useRealTimers();
        }
      });
    }
  });

  it("on Feb 29 the max bound is Feb 28, not Mar 1 (someone born Mar 1 is still too young)", () => {
    at("2028-02-29T17:00:00Z"); // noon Feb 29 in New York
    expect(yearsAgo(MIN_AGE)).toBe("2014-02-28");
    expect(computeAge(yearsAgo(MIN_AGE))).toBe(MIN_AGE);
  });
});
