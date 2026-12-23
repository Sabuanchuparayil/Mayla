'use client';

import { useState } from 'react';
import { ChipSelect } from '@/components/ui/chip-select';
import {
  LANGUAGES,
  MAX_PROFILE_LANGUAGES,
  TOP_LANGUAGE_CODES,
  languageLabel,
} from '@/lib/constants/languages';

/**
 * Languages someone is comfortable chatting in: a handful of common ones first,
 * the rest one tap away, and one marked primary. Order is the priority — the
 * first code is primary — so reordering is how "primary" changes.
 */
export function LanguagePicker({
  value,
  onChange,
  max = MAX_PROFILE_LANGUAGES,
  showPrimary = true,
}: {
  value: string[];
  onChange: (codes: string[]) => void;
  max?: number;
  showPrimary?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);

  // A language already chosen from the long list must stay visible when collapsed.
  const visible = LANGUAGES.filter(
    (l) => showAll || TOP_LANGUAGE_CODES.includes(l.code) || value.includes(l.code),
  );

  return (
    <div className="space-y-3">
      <ChipSelect
        options={visible.map((l) => ({ value: l.code, label: l.label }))}
        value={value}
        onChange={onChange}
        max={max}
      />
      {!showAll ? (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="text-xs font-medium text-primary hover:underline"
        >
          More languages
        </button>
      ) : null}
      {showPrimary && value.length > 1 ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Main language
          <select
            value={value[0]}
            onChange={(e) => onChange([e.target.value, ...value.filter((code) => code !== e.target.value)])}
            className="rounded-lg border border-warm-300 bg-transparent px-2 py-1 text-sm text-foreground dark:border-warm-400/20"
          >
            {value.map((code) => (
              <option key={code} value={code}>
                {languageLabel(code)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
