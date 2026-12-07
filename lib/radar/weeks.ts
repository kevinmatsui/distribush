/**
 * ISO-8601 weeks in UTC ("2026-W49"). Weeks start on Monday 00:00 UTC; week 1 is the week that
 * contains the year's first Thursday, so early-January days can belong to the previous year's
 * last week and late-December days to the next year's week 1.
 */

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const WEEK_RE = /^(\d{4})-W(\d{2})$/;

/** Monday 00:00 UTC of the week containing `d`. */
export function startOfIsoWeek(d: Date): Date {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (day.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(day.getTime() - dow * DAY_MS);
}

/** "YYYY-Www" for the ISO week containing `d` (UTC). */
export function isoWeek(d: Date): string {
  if (Number.isNaN(d.getTime())) throw new RangeError("Invalid date");
  const monday = startOfIsoWeek(d);
  // The ISO year is the year of this week's Thursday.
  const thursday = new Date(monday.getTime() + 3 * DAY_MS);
  const year = thursday.getUTCFullYear();
  const week1Monday = startOfIsoWeek(new Date(Date.UTC(year, 0, 4)));
  const week = Math.round((monday.getTime() - week1Monday.getTime()) / WEEK_MS) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function isIsoWeek(s: string): boolean {
  const m = WEEK_RE.exec(s);
  if (!m) return false;
  const week = Number(m[2]);
  if (week < 1) return false;
  // Round-trip check rejects W53 in 52-week years.
  return isoWeek(weekStartUnchecked(Number(m[1]), week)) === s;
}

function weekStartUnchecked(year: number, week: number): Date {
  const week1Monday = startOfIsoWeek(new Date(Date.UTC(year, 0, 4)));
  return new Date(week1Monday.getTime() + (week - 1) * WEEK_MS);
}

/** Monday 00:00 UTC of an ISO week string. */
export function isoWeekStart(week: string): Date {
  const m = WEEK_RE.exec(week);
  if (!m || !isIsoWeek(week)) throw new RangeError(`Invalid ISO week: ${week}`);
  return weekStartUnchecked(Number(m[1]), Number(m[2]));
}

/** The week `n` weeks after (negative: before) `week`. */
export function shiftWeek(week: string, n: number): string {
  return isoWeek(new Date(isoWeekStart(week).getTime() + n * WEEK_MS));
}

/** The most recent ISO week that has fully ended before `now`. */
export function lastCompleteWeek(now: Date): string {
  return isoWeek(new Date(startOfIsoWeek(now).getTime() - DAY_MS));
}

/** `count` consecutive weeks ending with (and including) `week`, oldest first. */
export function weeksEnding(week: string, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(shiftWeek(week, -i));
  return out;
}
