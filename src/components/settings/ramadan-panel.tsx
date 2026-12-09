'use client';

import { useEffect, useState } from 'react';
import { Card, CardHeader } from '@/components/ui/card';
import { apiFetch } from '@/lib/api/client';

type Mode = 'OFF' | 'PAUSE' | 'MARRIAGE_ONLY';

const OPTIONS: { value: Mode; label: string; description: string }[] = [
  { value: 'OFF', label: 'As usual', description: 'Nothing changes.' },
  {
    value: 'PAUSE',
    label: 'Take a break',
    description:
      'Your profile rests for the month — you are not shown to anyone and you have no deck. Matches and chats stay as they are, and everything returns by itself when Ramadan ends.',
  },
  {
    value: 'MARRIAGE_ONLY',
    label: 'Marriage-minded only',
    description:
      'During Ramadan you only see, and are only seen by, people who are looking for marriage or a life partner.',
  },
];

export function RamadanPanel() {
  const [mode, setMode] = useState<Mode>('OFF');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiFetch<{ profile: { ramadanMode?: Mode } | null }>('/api/users/me/profile').then((r) => {
      if (r.success && r.data.profile?.ramadanMode) setMode(r.data.profile.ramadanMode);
    });
  }, []);

  async function choose(next: Mode) {
    setMode(next);
    const result = await apiFetch('/api/users/me/profile', {
      method: 'PATCH',
      body: JSON.stringify({ ramadanMode: next }),
    });
    setSaved(result.success);
    if (result.success) setTimeout(() => setSaved(false), 2500);
  }

  return (
    <div id="ramadan">
      <Card>
        <CardHeader
          title="Ramadan"
          description="How would you like to use Mayla this month? You can change this any time."
        />
        <fieldset className="space-y-3">
          <legend className="sr-only">Ramadan mode</legend>
          {OPTIONS.map((option) => (
            <label key={option.value} className="flex cursor-pointer items-start gap-3 text-sm">
              <input
                type="radio"
                name="ramadan-mode"
                className="mt-1"
                checked={mode === option.value}
                onChange={() => void choose(option.value)}
              />
              <span>
                <span className="font-medium">{option.label}</span>
                <span className="block text-xs text-muted-foreground">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {saved ? (
          <p role="status" className="mt-3 text-xs text-emerald-600">
            Saved
          </p>
        ) : null}
      </Card>
    </div>
  );
}
