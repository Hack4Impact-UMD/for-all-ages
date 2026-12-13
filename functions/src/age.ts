// Age rules for self-registration. src/utils/age.ts is the client copy.

export const MIN_AGE = 14;
export const MAX_AGE = 110;

export type UserType = "student" | "adult";

/** Registration runs on New York time; ages count from the date there. */
export const PROGRAM_TIME_ZONE = "America/New_York";

/** The calendar date of `now` in the program's time zone. */
function programDate(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PROGRAM_TIME_ZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}

const isLeapYear = (year: number) =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/**
 * Age in whole years from a YYYY-MM-DD string, as of `today`'s date in New
 * York, or null if it isn't a real calendar date (e.g. 2001-02-29).
 */
export function computeAge(dob: unknown, today: Date = new Date()): number | null {
  if (typeof dob !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [year, month, day] = dob.split("-").map(Number);
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return null;
  const now = programDate(today);
  let age = now.year - year;
  if (now.month < month || (now.month === month && now.day < day)) age--;
  return age;
}

export function isPlausibleAge(age: number): boolean {
  return age >= MIN_AGE && age <= MAX_AGE;
}

/** 55+ are adults, under 36 are students; 36-54 wait for an admin to decide. */
export function userTypeForAge(age: number): UserType | null {
  if (age >= 55) return "adult";
  if (age >= 36) return null;
  return "student";
}
