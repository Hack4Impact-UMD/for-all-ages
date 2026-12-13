// @vitest-environment node
// The client (src/utils/age.ts) and the server (functions/src/age.ts) must
// agree on a registrant's age, or the client picks a user_type that
// upsertUser then rejects. Both count "today" as the calendar date in the
// program's time zone (America/New_York), whatever the browser's zone is.
import { describe, it, expect, vi, afterEach } from "vitest";
import * as client from "../../src/utils/age";
import * as server from "../../functions/src/age";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = (iso: string) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(iso));
};

describe("computeAge client/server parity", () => {
  it("agrees the evening before a birthday in New York (UTC is already the birthday)", () => {
    // 2026-12-12T01:00Z is Dec 11, 8pm in New York.
    at("2026-12-12T01:00:00Z");
    expect(client.computeAge("1990-12-12")).toBe(35);
    expect(server.computeAge("1990-12-12")).toBe(35);
    expect(client.userTypeForAge(35)).toBe("student");
    expect(server.userTypeForAge(server.computeAge("1990-12-12")!)).toBe("student");
  });

  it("a browser in New York and the server agree (the reported 400)", () => {
    // Run the client as a New York browser would. Vitest's default "forks"
    // pool gives each file its own process; TZ is restored either way.
    const originalTz = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      at("2026-12-12T01:00:00Z");
      expect(new Date().getDate()).toBe(11); // sanity: local zone took effect
      expect(client.computeAge("1990-12-12")).toBe(server.computeAge("1990-12-12"));
      expect(client.computeAge("1990-12-12")).toBe(35);
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
  });

  it("a browser far ahead of New York (Tokyo) still uses the New York date", () => {
    const originalTz = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      at("2026-12-11T20:00:00Z"); // Dec 12 5am in Tokyo, Dec 11 3pm in New York
      expect(client.computeAge("1990-12-12")).toBe(35);
      expect(server.computeAge("1990-12-12")).toBe(35);
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
  });

  it("flips at New York midnight, not UTC or local midnight", () => {
    at("2026-12-12T04:59:00Z"); // 11:59pm Dec 11 in New York
    expect(client.computeAge("1990-12-12")).toBe(35);
    expect(server.computeAge("1990-12-12")).toBe(35);
    at("2026-12-12T05:01:00Z"); // 12:01am Dec 12 in New York
    expect(client.computeAge("1990-12-12")).toBe(36);
    expect(server.computeAge("1990-12-12")).toBe(36);
  });

  it("server honours an explicit `today` the same way", () => {
    expect(server.computeAge("1990-12-12", new Date("2026-12-12T01:00:00Z"))).toBe(35);
    expect(server.computeAge("1990-12-12", new Date("2026-12-12T12:00:00Z"))).toBe(36);
  });

  it("both reject impossible calendar dates", () => {
    at("2026-12-12T12:00:00Z");
    for (const dob of ["2001-02-29", "2001-04-31", "2001-13-01", "2001-00-10", "2001-01-00"]) {
      expect(client.computeAge(dob), `client ${dob}`).toBeNull();
      expect(server.computeAge(dob), `server ${dob}`).toBeNull();
    }
    // A real leap day is fine.
    expect(client.computeAge("2000-02-29")).toBe(26);
    expect(server.computeAge("2000-02-29")).toBe(26);
  });

  it("does not depend on the machine's local or UTC date getters", () => {
    at("2026-12-12T01:00:00Z");
    // If either module read the local/UTC calendar fields, these bogus values
    // would change the answer.
    for (const getter of [
      "getFullYear",
      "getMonth",
      "getDate",
      "getUTCFullYear",
      "getUTCMonth",
      "getUTCDate",
    ] as const) {
      vi.spyOn(Date.prototype, getter).mockReturnValue(1);
    }
    expect(client.computeAge("1990-12-12")).toBe(35);
    expect(server.computeAge("1990-12-12")).toBe(35);
  });
});
