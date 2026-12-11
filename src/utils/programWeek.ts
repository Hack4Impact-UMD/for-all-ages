// Global function to calculate week number based off of startDate

// Weeks are counted in whole calendar days (local time) from the start date's
// day, so the current week is always the one whose date label holds today.
const MS_PER_DAY = 1000 * 60 * 60 * 24;

// Local calendar day `days` after the start date's day (DST-safe).
function startDayPlus(start: Date, days: number): Date {
    return new Date(start.getFullYear(), start.getMonth(), start.getDate() + days);
}

export function getCurrentWeek(
    startDate: string | null | undefined, 
    numWeeks: number,
    started?: boolean
) : number {

    //Returns 1 if program has not started yet. After End Program the old
    //startDate is kept with started=false, so that counts as not started too.
    if (!startDate || started === false) return 1;

    const start = new Date(startDate);
    const now = new Date();
    const days = Math.round(
        (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
            Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) / MS_PER_DAY
    );
    const elapsed = Math.floor(days / 7);
    // A malformed startDate gives NaN; treat it as not started (matches the
    // server's currentProgramWeek in functions/src/index.ts).
    if (!Number.isFinite(elapsed)) return 1;
    return Math.min(Math.max(elapsed + 1, 1), numWeeks);
}

// Function for returning the display label for the week "Apr 19 - Apr 25"
export function getWeekDateLabel(
    startDate: string | null | undefined,
    weekNumber : number
) : string {

    if (!startDate) return `Week ${weekNumber}`;
    const start = new Date(startDate);
    const weekStart = startDayPlus(start, (weekNumber - 1) * 7);
    const weekEnd = startDayPlus(start, (weekNumber - 1) * 7 + 6);

    const fmt = (d: Date) => d.toLocaleDateString('en-US', {month: 'short', day: 'numeric'});

    return `${fmt(weekStart)} - ${fmt(weekEnd)}`
}

// Returns a long-form date range label g "April 5th - April 11th"
export function getWeekDateLabelLong(
    startDate: string | null | undefined,
    weekNumber: number
): string {
    if (!startDate) return '';
    const start = new Date(startDate);
    const weekStart = startDayPlus(start, (weekNumber - 1) * 7);
    const weekEnd = startDayPlus(start, (weekNumber - 1) * 7 + 6);

    const ordinal = (d: number) => {
        const s = ['th', 'st', 'nd', 'rd'];
        const v = d % 100;
        return d + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
    };

    const fmt = (d: Date) =>
        d.toLocaleDateString('en-US', { month: 'long' }) + ' ' + ordinal(d.getDate());

    return `${fmt(weekStart)} - ${fmt(weekEnd)}`;
}