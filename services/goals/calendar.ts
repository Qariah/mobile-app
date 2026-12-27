// @ai-generated
/** Local calendar days as 'YYYY-MM-DD' keys. Pure: no clock, no storage. */

/** 'YYYY-MM-DD' of a local date. */
export function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The local day `offset` days from `date` (negative = earlier). */
export function shiftDay(date: Date, offset: number): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + offset);
  return d;
}

/** The local midnight of a key. */
export function dateOfDay(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDays(key: string, offset: number): string {
  return dayKey(shiftDay(dateOfDay(key), offset));
}

/** Whole days from `from` to `to`. In UTC, so a clock change adds no hour. */
export function daysBetween(from: string, to: string): number {
  const utc = (key: string) => {
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

export function isDayKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    dayKey(dateOfDay(value)) === value
  );
}
