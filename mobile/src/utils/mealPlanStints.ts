/**
 * Date logic for the meal-plan builder. Pure, no React.
 *
 * A plan is a start date plus a length in days, split into back-to-back stints,
 * one vendor each. Every stint but the last has a length the buyer sets; the last
 * takes whatever days are left, so the stints always cover the plan exactly
 * (the server rejects overlaps and holes: backend/mealPlans/quote.js).
 *
 * Dates are calendar dates 'YYYY-MM-DD', computed in UTC so a device's time zone
 * can never shift a day.
 */

export const MIN_STINT_DAYS = 3;
const DAY = 86_400_000;

const parse = (iso: string) => new Date(`${iso}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(iso: string, n: number): string {
  return fmt(new Date(parse(iso).getTime() + n * DAY));
}

/** Today's calendar date on this device, as 'YYYY-MM-DD'. */
export function localToday(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The first day a plan can start: the soonest any vendor allows is 48h notice by default. */
export function earliestStart(noticeHours = 48, now = new Date()): string {
  return addDays(localToday(now), Math.ceil(noticeHours / 24));
}

/** Minimum length of a stint with this vendor. */
export function stintMinDays(plan: { min_days?: number | string | null }): number {
  return Math.max(MIN_STINT_DAYS, Number(plan.min_days ?? MIN_STINT_DAYS) || MIN_STINT_DAYS);
}

export interface StintInput { days?: number }
export interface ChainedStint { start_date: string; end_date: string; days: number }

/**
 * Lay stints end to end from `startDate`. Every stint but the last uses its own
 * `days`; the last gets the remainder of `totalDays`. `days` comes back <= 0 for
 * the last stint when the others already use the whole plan.
 */
export function chainStints(startDate: string, totalDays: number, stints: StintInput[]): ChainedStint[] {
  let cursor = startDate;
  let used = 0;
  return stints.map((s, i) => {
    const last = i === stints.length - 1;
    const days = last ? totalDays - used : Math.max(1, Math.floor(s.days ?? 1));
    used += days;
    const start = cursor;
    const end = addDays(start, Math.max(days, 1) - 1);
    cursor = addDays(end, 1);
    return { start_date: start, end_date: end, days };
  });
}

/**
 * Lengths after adding a stint at the end: the current last stint (which held the
 * remainder) is halved, and the new last stint gets the other half. Returns the
 * `days` to store for every stint but the new last one.
 */
export function splitForNewStint(totalDays: number, days: number[]): number[] {
  const fixed = days.slice(0, -1);
  const used = fixed.reduce((a, b) => a + b, 0);
  const remainder = totalDays - used;
  return [...fixed, Math.max(1, Math.ceil(remainder / 2))];
}

/** Plan end date (inclusive). */
export function planEnd(startDate: string, totalDays: number): string {
  return addDays(startDate, totalDays - 1);
}

/** A calendar date for display, e.g. "Tue, 20 Oct", in the app's language. */
export function fmtPlanDate(iso: string, locale: string, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const d = parse(String(iso).slice(0, 10));
  try {
    return d.toLocaleDateString(locale, {
      timeZone: 'UTC', day: 'numeric', month: 'short',
      ...(opts.weekday ? { weekday: 'short' } : {}),
      ...(opts.year ? { year: 'numeric' } : {}),
    });
  } catch {
    return fmt(d);
  }
}
