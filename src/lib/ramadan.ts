/**
 * Ramadan, as the Umm al-Qura calendar (the Saudi civil calendar, built into
 * the runtime's ICU data) puts it. The real start can differ by a day with local
 * moon sighting, so `RAMADAN_START` / `RAMADAN_END` (YYYY-MM-DD) override it for
 * a given year without a deploy of new code.
 */
const DAY_MS = 86_400_000;
const month = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { month: 'numeric', timeZone: 'UTC' });

export type RamadanWindow = { start: Date; end: Date };

const cache = new Map<number, RamadanWindow | null>();

function parseDay(value: string | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** First and last day of Ramadan that begins in the given Gregorian year, if any. */
export function ramadanIn(year: number): RamadanWindow | null {
  const overrideStart = parseDay(process.env.RAMADAN_START);
  const overrideEnd = parseDay(process.env.RAMADAN_END);
  if (overrideStart && overrideEnd && overrideStart.getUTCFullYear() === year) {
    return { start: overrideStart, end: overrideEnd };
  }

  if (cache.has(year)) return cache.get(year) ?? null;

  let start: Date | null = null;
  let end: Date | null = null;
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d = new Date(d.getTime() + DAY_MS)) {
    if (month.format(d) === '9') {
      start ??= d;
      end = d;
    }
  }
  const window = start && end ? { start, end } : null;
  cache.set(year, window);
  return window;
}

/** The Ramadan that is under way, or the next one starting within `lookaheadDays`. */
export function ramadanAround(now: Date, lookaheadDays = 0): (RamadanWindow & { year: number; active: boolean }) | null {
  for (const year of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    const window = ramadanIn(year);
    if (!window) continue;
    const active = now >= window.start && now < new Date(window.end.getTime() + DAY_MS);
    const soon = !active && now < window.start && window.start.getTime() - now.getTime() <= lookaheadDays * DAY_MS;
    if (active || soon) return { ...window, year, active };
  }
  return null;
}

export function isRamadan(now = new Date()): boolean {
  return ramadanAround(now)?.active ?? false;
}
