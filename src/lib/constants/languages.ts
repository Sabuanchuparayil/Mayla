/**
 * Canonical language model.
 *
 * The product UI ships in English only at launch, but the languages a person
 * speaks are user data, not UI config: they are stored as stable codes, capped in
 * number, and used to rank profiles rather than to hide them.
 *
 * `normalizeLanguage` accepts the legacy free-text labels ("Arabic", "Filipino")
 * that older rows already contain, so existing profiles keep working without a
 * data migration.
 */
export type LanguageCode =
  | 'en'
  | 'ar'
  | 'hi'
  | 'ur'
  | 'fil'
  | 'ml'
  | 'fa'
  | 'tr'
  | 'bn'
  | 'ru'
  | 'fr'
  | 'es'
  | 'de'
  | 'zh'
  | 'ta'
  | 'ne'
  | 'si'
  | 'other';

export const LANGUAGES: { code: LanguageCode; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ur', label: 'Urdu' },
  { code: 'fil', label: 'Filipino' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'fa', label: 'Farsi' },
  { code: 'tr', label: 'Turkish' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ru', label: 'Russian' },
  { code: 'fr', label: 'French' },
  { code: 'es', label: 'Spanish' },
  { code: 'de', label: 'German' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ta', label: 'Tamil' },
  { code: 'ne', label: 'Nepali' },
  { code: 'si', label: 'Sinhala' },
  { code: 'other', label: 'Other' },
];

export const LANGUAGE_LABELS = LANGUAGES.map((l) => l.label);

export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);

/** A profile may list a handful of languages; more than this is noise. */
export const MAX_PROFILE_LANGUAGES = 3;

/** Languages someone may ask for in a match preference. */
export const MAX_PREFERRED_LANGUAGES = 5;

const BY_LABEL = new Map<string, LanguageCode>([
  ...LANGUAGES.map((l): [string, LanguageCode] => [l.label.toLowerCase(), l.code]),
  // Names people (and the old locale list) use for the same language.
  ['tagalog', 'fil'],
  ['tl', 'fil'],
  ['persian', 'fa'],
]);
const BY_CODE = new Set<string>(LANGUAGE_CODES);

/** Map a stored label or code onto a canonical code. Unknown values return null. */
export function normalizeLanguage(value: string): LanguageCode | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (BY_CODE.has(lower)) return lower as LanguageCode;
  return BY_LABEL.get(lower) ?? null;
}

/** Human label for a stored language value, tolerant of legacy labels. */
export function languageLabel(value: string | null | undefined): string {
  if (!value) return '';
  const code = normalizeLanguage(value);
  if (!code) return value;
  return LANGUAGES.find((l) => l.code === code)?.label ?? value;
}

/** The set shown first at signup; the rest sit behind "More languages". */
export const TOP_LANGUAGE_CODES: LanguageCode[] = ['en', 'ar', 'hi', 'ur', 'ml', 'fil', 'fa', 'ru'];

/**
 * Stored form of a person's languages: canonical codes, no duplicates, capped.
 * Order is meaningful — the first is their primary language, the one a
 * translation into "their" language targets.
 */
export function canonicalLanguages(values: readonly string[], max = MAX_PROFILE_LANGUAGES): LanguageCode[] {
  const codes: LanguageCode[] = [];
  for (const value of values) {
    const code = normalizeLanguage(value);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes.slice(0, max);
}

export function primaryLanguage(values: readonly string[]): LanguageCode | null {
  return canonicalLanguages(values)[0] ?? null;
}

/** Languages two people share, by code, so "Arabic" and "ar" count as the same. */
export function sharedLanguages(a: readonly string[], b: readonly string[]): LanguageCode[] {
  const theirs = new Set(canonicalLanguages(b));
  return canonicalLanguages(a).filter((code) => theirs.has(code));
}

/**
 * The language a piece of writing is probably in, judged by script alone. Only
 * scripts that point to one language are reported; Arabic script is shared by
 * Arabic, Urdu and Persian, so it is called Urdu only on letters Urdu alone
 * uses, and left undecided when it could be Persian.
 */
export function detectLanguageFromScript(text: string): LanguageCode | null {
  if (/[\u0D00-\u0D7F]/.test(text)) return 'ml';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0D80-\u0DFF]/.test(text)) return 'si';
  if (/[\u0980-\u09FF]/.test(text)) return 'bn';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (/[\u0400-\u04FF]/.test(text)) return 'ru';
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
  if (/[\u0600-\u06FF]/.test(text)) {
    if (/[\u0679\u0688\u0691\u06BA\u06D2]/.test(text)) return 'ur';
    if (/[\u067E\u0686\u0698\u06AF]/.test(text)) return null;
    return 'ar';
  }
  return null;
}
