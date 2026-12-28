/**
 * Calendar dates in India Standard Time (UTC+05:30, no daylight saving). The servers run in UTC, so
 * "today" taken from toISOString() is yesterday in India until 05:30 IST. Use these for business dates.
 */
const IST_OFFSET_MS = 330 * 60_000;

/** The IST calendar date (YYYY-MM-DD) of a moment, `days` later. */
export function istDate(at: Date = new Date(), days = 0): string {
  return new Date(at.getTime() + IST_OFFSET_MS + days * 86_400_000).toISOString().slice(0, 10);
}

/** The IST calendar year of a moment. */
export function istYear(at: Date = new Date()): number {
  return Number(istDate(at).slice(0, 4));
}

/** 23:59 IST on a calendar date, as a moment (for deadlines "by the end of" that day). */
export function istEndOfDay(ymd: string): Date {
  return new Date(`${ymd}T23:59:00+05:30`);
}
