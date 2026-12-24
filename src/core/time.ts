// Time-zone helpers built on Intl. All instants are epoch milliseconds (UTC).

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
}

export type WallParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

export function wallPartsInZone(utcMs: number, tz: string): WallParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour! % 24,
    minute: out.minute!,
    second: out.second!,
  };
}

/** Offset in ms of `tz` relative to UTC at the given instant. */
export function zoneOffsetMs(utcMs: number, tz: string): number {
  const w = wallPartsInZone(utcMs, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const truncated = utcMs - (utcMs % 1000);
  return asUtc - truncated;
}

/**
 * Convert a wall-clock time in `tz` to a UTC instant.
 * Non-existent local times (spring-forward gap) resolve using the offset in effect before the gap.
 * Ambiguous local times (fall-back) resolve to the earlier instant.
 */
export function zonedWallToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  const off1 = zoneOffsetMs(wall, tz);
  let utc = wall - off1;
  const off2 = zoneOffsetMs(utc, tz);
  if (off2 !== off1) {
    const alt = wall - off2;
    // Prefer a candidate whose wall clock matches the request; otherwise keep the first guess.
    if (zoneOffsetMs(alt, tz) === off2) utc = alt;
  }
  return utc;
}

/** Parse "YYYY-MM-DDTHH:mm" (datetime-local) interpreted in `tz`. */
export function parseLocalDateTime(value: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return zonedWallToUtc(y, mo, d, h, mi, tz);
}

export function formatLocalDateTime(utcMs: number, tz: string): string {
  const w = wallPartsInZone(utcMs, tz);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${w.year}-${p(w.month)}-${p(w.day)}T${p(w.hour)}:${p(w.minute)}`;
}

export function formatHumanTime(utcMs: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(utcMs)) + ` (${tz})`;
}

/** UTC instant of local midnight for the local calendar day containing utcMs. */
export function localDayStart(utcMs: number, tz: string): number {
  const w = wallPartsInZone(utcMs, tz);
  return zonedWallToUtc(w.year, w.month, w.day, 0, 0, tz);
}

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/**
 * Next local posting slot strictly after `minUtc` at one of the given local hours.
 * Returns the earliest matching instant within `maxDays`.
 */
export function nextLocalSlot(minUtc: number, tz: string, hours: number[], maxDays = 8): number {
  const startDay = localDayStart(minUtc, tz);
  const candidates: number[] = [];
  for (let d = 0; d <= maxDays; d++) {
    const dayUtc = startDay + d * DAY + 12 * HOUR; // mid-day anchor to read the local date safely
    const w = wallPartsInZone(dayUtc, tz);
    for (const h of hours) {
      candidates.push(zonedWallToUtc(w.year, w.month, w.day, h, 0, tz));
    }
  }
  candidates.sort((a, b) => a - b);
  const hit = candidates.find((c) => c > minUtc);
  if (hit === undefined) throw new Error('no slot found');
  return hit;
}

export function toIcsUtc(utcMs: number): string {
  return new Date(utcMs).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}
