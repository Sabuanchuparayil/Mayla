import { describe, expect, it } from 'vitest';
import { NOTE_MAX_LENGTH, normalizeNote } from '@/lib/notes';

describe('normalizeNote', () => {
  it('trims, and treats blank as no note', () => {
    expect(normalizeNote('  hello  ')).toBe('hello');
    expect(normalizeNote('   ')).toBeNull();
    expect(normalizeNote(undefined)).toBeNull();
  });

  it('accepts exactly the limit and rejects one over', () => {
    expect(normalizeNote('x'.repeat(NOTE_MAX_LENGTH))).toHaveLength(NOTE_MAX_LENGTH);
    expect(() => normalizeNote('x'.repeat(NOTE_MAX_LENGTH + 1))).toThrow(/limited to/);
  });
});
