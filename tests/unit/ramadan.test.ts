import { afterEach, describe, expect, it } from 'vitest';
import { isRamadan, ramadanAround, ramadanIn } from '@/lib/ramadan';

afterEach(() => {
  delete process.env.RAMADAN_START;
  delete process.env.RAMADAN_END;
});

const day = (value: Date | undefined) => value?.toISOString().slice(0, 10);

describe('Ramadan dates', () => {
  it('follows the Umm al-Qura calendar', () => {
    expect(day(ramadanIn(2026)?.start)).toBe('2026-02-18');
    expect(day(ramadanIn(2026)?.end)).toBe('2026-03-19');
    expect(day(ramadanIn(2027)?.start)).toBe('2027-02-08');
  });

  it('is active through the last day and over the day after', () => {
    expect(isRamadan(new Date('2026-03-01T12:00:00Z'))).toBe(true);
    expect(isRamadan(new Date('2026-03-19T23:00:00Z'))).toBe(true);
    expect(isRamadan(new Date('2026-03-20T00:00:00Z'))).toBe(false);
  });

  it('can look ahead for the prompt without being active yet', () => {
    const soon = ramadanAround(new Date('2026-02-13T00:00:00Z'), 7);
    expect(soon).toMatchObject({ active: false, year: 2026 });
    expect(ramadanAround(new Date('2026-02-01T00:00:00Z'), 7)).toBeNull();
  });

  it('lets the dates be overridden for local moon sighting', () => {
    process.env.RAMADAN_START = '2026-02-19';
    process.env.RAMADAN_END = '2026-03-20';
    expect(day(ramadanIn(2026)?.start)).toBe('2026-02-19');
    expect(isRamadan(new Date('2026-03-19T12:00:00Z'))).toBe(true);
  });
});
