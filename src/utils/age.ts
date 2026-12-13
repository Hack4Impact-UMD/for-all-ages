import type { Question } from "../types";

// Self-registration only accepts dates of birth in this age range; anything
// outside it is almost certainly a typo. Admin manual entry skips the check.
// Keep in sync with functions/src/age.ts (computeAge must match exactly).
export const MIN_AGE = 14;
export const MAX_AGE = 110;

export type UserType = "student" | "adult";

export function isDateOfBirthQuestion(question: Question): boolean {
  if (question.lockedKey === "date of birth") return true;
  const title = question.title.toLowerCase();
  return title.includes("date of birth") || title.includes("birthday") || title === "dob";
}

/** Registration runs on New York time; ages count from the date there. */
export const PROGRAM_TIME_ZONE = "America/New_York";

/** The calendar date of `now` in the program's time zone (month is 1-12). */
export function programDate(now: Date): { year: number; month: number; day: number } {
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

const ymd = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

/**
 * Today's date in New York as YYYY-MM-DD: the latest date of birth computeAge
 * accepts (age 0). Used as the DOB picker's max for manual entry.
 */
export function programToday(now: Date = new Date()): string {
  const { year, month, day } = programDate(now);
  return ymd(year, month, day);
}

/**
 * The date `years` years before New York's today, as YYYY-MM-DD, for the DOB
 * picker's min/max, so the picker agrees with computeAge in any browser zone.
 * Feb 29 maps to Feb 28 in a non-leap year (computeAge counts a Feb 29
 * birthday from Mar 1, so Mar 1 would be a year too young).
 */
export function yearsAgo(years: number, now: Date = new Date()): string {
  const { year, month, day } = programDate(now);
  const target = year - years;
  const safeDay = month === 2 && day === 29 && !isLeapYear(target) ? 28 : day;
  return ymd(target, month, safeDay);
}

/**
 * Age in whole years from a YYYY-MM-DD string, as of `today`'s date in New
 * York, or null if it isn't a real calendar date (e.g. 2001-02-29).
 */
export function computeAge(dob: string, today: Date = new Date()): number | null {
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
