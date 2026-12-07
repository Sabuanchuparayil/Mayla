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
  { code: 'other', label: 'Other' },
];

export const LANGUAGE_LABELS = LANGUAGES.map((l) => l.label);

export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);

/** A profile may list a handful of languages; more than this is noise. */
export const MAX_PROFILE_LANGUAGES = 3;

const BY_LABEL = new Map(LANGUAGES.map((l) => [l.label.toLowerCase(), l.code]));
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
