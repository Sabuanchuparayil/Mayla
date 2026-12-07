'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChipSelect, SingleSelectChips } from '@/components/ui/chip-select';
import { CompletenessRing } from '@/components/ui/completeness-ring';
import { PromptPicker, type PersonalityPrompt } from '@/components/ui/prompt-picker';
import { apiFetch } from '@/lib/api/client';
import { EDUCATION_LEVELS, INDUSTRIES, LIFESTYLE_TAGS } from '@/lib/constants/profile-options';

type Profile = {
  bio: string | null;
  education: string | null;
  industry: string | null;
  lifestyle: string[];
  interests: string[];
  personalityPrompts: PersonalityPrompt[];
};

type Answer = string | string[] | PersonalityPrompt[];

type Question = {
  key: keyof Profile;
  title: string;
  answered: (p: Profile) => boolean;
};

/** Most useful first: what other people read before they decide. */
const QUESTIONS: Question[] = [
  { key: 'personalityPrompts', title: 'Pick a prompt and answer it', answered: (p) => p.personalityPrompts.length > 0 },
  { key: 'lifestyle', title: 'What is your lifestyle like?', answered: (p) => p.lifestyle.length > 0 },
  { key: 'education', title: 'What did you study?', answered: (p) => Boolean(p.education) },
  { key: 'industry', title: 'What field do you work in?', answered: (p) => Boolean(p.industry) },
  { key: 'interests', title: 'What are you into?', answered: (p) => p.interests.length > 0 },
  { key: 'bio', title: 'Say a little about yourself', answered: (p) => Boolean(p.bio?.trim()) },
];

const SKIPPED_KEY = 'mayla:profile-questions-skipped';

function readSkipped(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SKIPPED_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

/**
 * One profile question at a time, offered once someone has a match and so a
 * reason to want a fuller profile. Answering shows the profile ring move.
 */
export function ProfileQuestion() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [completeness, setCompleteness] = useState(0);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [answer, setAnswer] = useState<Answer>('');
  const [saving, setSaving] = useState(false);
  const [gained, setGained] = useState<number | null>(null);

  useEffect(() => {
    apiFetch<{ profile: Profile | null; completeness: number }>('/api/users/me/profile').then((r) => {
      if (r.success && r.data.profile) {
        setProfile(r.data.profile);
        setCompleteness(r.data.completeness);
        setSkipped(readSkipped());
      }
    });
  }, []);

  if (!profile) return null;

  const question = QUESTIONS.find((q) => !q.answered(profile) && !skipped.includes(q.key));
  if (!question && gained === null) return null;

  async function save() {
    if (!question) return;
    setSaving(true);
    const value = question.key === 'interests' && typeof answer === 'string'
      ? answer.split(',').map((t) => t.trim()).filter(Boolean)
      : answer;
    const result = await apiFetch<{ completeness: number }>('/api/users/me/profile', {
      method: 'PATCH',
      body: JSON.stringify({ [question.key]: value }),
    });
    setSaving(false);
    if (!result.success) return;

    const after = await apiFetch<{ profile: Profile | null; completeness: number }>('/api/users/me/profile');
    if (after.success && after.data.profile) {
      setGained(after.data.completeness - completeness);
      setProfile(after.data.profile);
      setCompleteness(after.data.completeness);
      setAnswer('');
    }
  }

  function skip() {
    if (!question) return;
    const next = [...skipped, question.key];
    setSkipped(next);
    setAnswer('');
    try {
      localStorage.setItem(SKIPPED_KEY, JSON.stringify(next));
    } catch {
      // Skipping just won't be remembered.
    }
  }

  const ready =
    typeof answer === 'string' ? answer.trim().length > 0
      : answer.length > 0 && (question?.key !== 'personalityPrompts' || (answer as PersonalityPrompt[]).every((p) => p.answer.trim()));

  return (
    <Card className="flex items-start gap-4 p-4">
      <CompletenessRing percent={completeness} size={56} />
      <div className="min-w-0 flex-1 space-y-3">
        {gained !== null && gained > 0 ? (
          <p className="text-sm font-medium text-emerald-600">
            Nice — your profile is {completeness}% complete (+{gained}%).
          </p>
        ) : null}

        {question ? (
          <>
            <p className="text-sm font-semibold">{question.title}</p>

            {question.key === 'personalityPrompts' ? (
              <PromptPicker
                value={Array.isArray(answer) ? (answer as PersonalityPrompt[]) : []}
                onChange={(v) => setAnswer(v)}
                max={1}
              />
            ) : null}
            {question.key === 'lifestyle' ? (
              <ChipSelect
                options={LIFESTYLE_TAGS}
                value={Array.isArray(answer) ? (answer as string[]) : []}
                onChange={(v) => setAnswer(v)}
                max={8}
              />
            ) : null}
            {question.key === 'education' ? (
              <SingleSelectChips
                options={EDUCATION_LEVELS.map((e) => ({ value: e, label: e }))}
                value={typeof answer === 'string' && answer ? answer : null}
                onChange={(v) => setAnswer(v)}
              />
            ) : null}
            {question.key === 'industry' ? (
              <SingleSelectChips
                options={INDUSTRIES.map((i) => ({ value: i, label: i }))}
                value={typeof answer === 'string' && answer ? answer : null}
                onChange={(v) => setAnswer(v)}
              />
            ) : null}
            {question.key === 'interests' ? (
              <input
                aria-label={question.title}
                placeholder="coffee, travel, fitness"
                value={typeof answer === 'string' ? answer : ''}
                onChange={(e) => setAnswer(e.target.value)}
                className="w-full rounded-xl border border-warm-300 bg-transparent p-3 text-sm dark:border-warm-400/20"
              />
            ) : null}
            {question.key === 'bio' ? (
              <textarea
                aria-label={question.title}
                rows={3}
                maxLength={500}
                value={typeof answer === 'string' ? answer : ''}
                onChange={(e) => setAnswer(e.target.value)}
                className="w-full resize-none rounded-xl border border-warm-300 bg-transparent p-3 text-sm dark:border-warm-400/20"
              />
            ) : null}

            <div className="flex gap-2">
              <Button size="sm" loading={saving} disabled={!ready} onClick={() => void save()}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={skip}>
                Not now
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </Card>
  );
}
