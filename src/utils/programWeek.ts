// Global function to calculate week number based off of startDate

import { programDate } from "./age";

// Weeks are counted in whole calendar days from the start date's day, taking
// both days in the program's zone (America/New_York) like the server's
// currentProgramWeek in functions/src/index.ts, so every admin sees the
// server's week whatever their browser's zone, and the current week is always
// the one whose date label holds today in New York.
const MS_PER_DAY = 1000 * 60 * 60 * 24;

// Days since the epoch of `date`'s calendar day in New York.
function programDayNumber(date: Date): number {
    const { year, month, day } = programDate(date);
    return Date.UTC(year, month - 1, day) / MS_PER_DAY;
}

// The New York calendar day `days` after the start date's day, as a Date at
// UTC midnight of that day (format it with timeZone "UTC"), or null if the
// start date is malformed.
function startDayPlus(startDate: string, days: number): Date | null {
    const start = new Date(startDate);
    if (Number.isNaN(start.getTime())) return null;
    return new Date((programDayNumber(start) + days) * MS_PER_DAY);
}

export function getCurrentWeek(
    startDate: string | null | undefined, 
    numWeeks: number,
    started?: boolean
) : number {

    //Returns 1 if program has not started yet. After End Program the old
    //startDate is kept with started=false, so that counts as not started too.
    if (!startDate || started === false) return 1;

    // A malformed startDate is treated as not started (matches the server).
    const start = new Date(startDate);
    if (Number.isNaN(start.getTime())) return 1;
    const days = programDayNumber(new Date()) - programDayNumber(start);
    const elapsed = Math.floor(days / 7);
    if (!Number.isFinite(elapsed)) return 1;
    return Math.min(Math.max(elapsed + 1, 1), numWeeks);
}

// Function for returning the display label for the week "Apr 19 - Apr 25"
export function getWeekDateLabel(
    startDate: string | null | undefined,
    weekNumber : number
) : string {

    if (!startDate) return `Week ${weekNumber}`;
    const weekStart = startDayPlus(startDate, (weekNumber - 1) * 7);
    const weekEnd = startDayPlus(startDate, (weekNumber - 1) * 7 + 6);
    if (!weekStart || !weekEnd) return `Week ${weekNumber}`;

    const fmt = (d: Date) => d.toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});

    return `${fmt(weekStart)} - ${fmt(weekEnd)}`
}

// Returns a long-form date range label g "April 5th - April 11th"
export function getWeekDateLabelLong(
    startDate: string | null | undefined,
    weekNumber: number
): string {
    if (!startDate) return '';
    const weekStart = startDayPlus(startDate, (weekNumber - 1) * 7);
    const weekEnd = startDayPlus(startDate, (weekNumber - 1) * 7 + 6);
    if (!weekStart || !weekEnd) return '';

    const ordinal = (d: number) => {
        const s = ['th', 'st', 'nd', 'rd'];
        const v = d % 100;
        return d + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
    };

    const fmt = (d: Date) =>
        d.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }) + ' ' + ordinal(d.getUTCDate());

    return `${fmt(weekStart)} - ${fmt(weekEnd)}`;
}