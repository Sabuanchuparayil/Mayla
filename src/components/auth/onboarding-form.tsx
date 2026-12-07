'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { WaitlistCard } from '@/components/auth/waitlist-card';
import type { WaitlistStatus } from '@/lib/city-gate';
import type { OnboardingDefaults } from '@/lib/profile/onboarding-defaults';
import { INTENT_OPTIONS } from '@/lib/profile/onboarding-intent';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ChipSelect, SingleSelectChips } from '@/components/ui/chip-select';
import { PhotoUpload } from '@/components/profile/photo-upload';
import { apiFetch } from '@/lib/api/client';
import { clearStoredInviteCode, readStoredInviteCode, readStoredSquadInvite } from '@/lib/invite-storage';
import { GENDERS, NATIONALITIES, LANGUAGES } from '@/lib/constants/profile-options';
import { MAX_PROFILE_LANGUAGES, normalizeLanguage } from '@/lib/constants/languages';

const STEPS = ['You', 'Intent', 'About you', 'Verify'] as const;

type FormData = {
  name: string;
  birthDate: string;
  gender: string;
  photos: string[];
  relationshipGoal: string;
  nationality: string;
  languages: string[];
  city: string;
};

type Draft = { step: number; form: FormData };

const draftKey = (userId: string) => `mayla:onboarding-draft:v1:${userId}`;

function readDraft(userId: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(userId));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

/** The browser's own languages, as the labels the language chips use. */
function browserLanguages(): string[] {
  const labels = navigator.languages
    .map((tag) => normalizeLanguage(tag.split('-')[0] ?? ''))
    .map((code) => LANGUAGES.find((l) => normalizeLanguage(l) === code))
    .filter((label): label is string => Boolean(label));
  return [...new Set(labels)].slice(0, MAX_PROFILE_LANGUAGES);
}

function initialState(userId: string, defaults?: OnboardingDefaults): Draft {
  const draft = readDraft(userId);
  if (draft) return draft;

  return {
    step: 0,
    form: {
      name: defaults?.name ?? '',
      birthDate: defaults?.birthDate ?? '',
      gender: defaults?.gender ?? '',
      photos: defaults?.photos ?? [],
      relationshipGoal: defaults?.relationshipGoal ?? '',
      nationality: defaults?.nationality ?? '',
      languages: defaults?.languages?.length ? defaults.languages : browserLanguages(),
      city: defaults?.city ?? '',
    },
  };
}

const noopSubscribe = () => () => undefined;

/**
 * The draft lives in localStorage, which the server cannot see, so the form
 * renders only once the browser has taken over; that keeps the saved answers
 * out of the server-rendered HTML instead of fighting hydration.
 */
export function OnboardingForm({ userId, defaults }: { userId: string; defaults?: OnboardingDefaults }) {
  const inBrowser = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!inBrowser) {
    return (
      <Card className="h-64 w-full max-w-lg animate-pulse">
        <span className="sr-only">Loading</span>
      </Card>
    );
  }
  return <Wizard userId={userId} defaults={defaults} />;
}

function Wizard({ userId, defaults }: { userId: string; defaults?: OnboardingDefaults }) {
  const router = useRouter();
  const [initial] = useState(() => initialState(userId, defaults));
  const [step, setStep] = useState(initial.step);
  const [form, setForm] = useState<FormData>(initial.form);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState<'verify' | 'later' | null>(null);
  const [waitlist, setWaitlist] = useState<WaitlistStatus | null>(null);

  // A refresh or an app switch on a phone must not cost the answers so far.
  useEffect(() => {
    try {
      localStorage.setItem(draftKey(userId), JSON.stringify({ step, form } satisfies Draft));
    } catch {
      // Private mode or a full disk: the form still works, it just won't resume.
    }
  }, [userId, step, form]);

  function update<K extends keyof FormData>(key: K, value: FormData[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const canProceed =
    step === 0
      ? form.name.trim().length > 0 && form.birthDate.length > 0 && form.gender.length > 0 && form.photos.length > 0
      : step === 1
        ? form.relationshipGoal.length > 0
        : true;

  async function finish(destination: 'verify' | 'later') {
    setError('');
    setLoading(destination);

    // The invite code arrives with the link that brought them here; nobody
    // types it during signup.
    const stored = readStoredInviteCode();
    const isSquad = readStoredSquadInvite();

    const result = await apiFetch<{ user: unknown; waitlist?: WaitlistStatus }>('/api/users/me', {
      method: 'PUT',
      body: JSON.stringify({
        name: form.name.trim(),
        birthDate: new Date(form.birthDate).toISOString(),
        gender: form.gender,
        photos: form.photos,
        relationshipGoal: form.relationshipGoal,
        nationality: form.nationality || undefined,
        languages: form.languages.length ? form.languages : undefined,
        city: form.city.trim() || undefined,
        country: form.nationality.length === 2 && form.nationality !== 'OTHER' ? form.nationality : undefined,
        referralCode: stored && !isSquad ? stored : undefined,
        squadCode: stored && isSquad ? stored : undefined,
      }),
    });

    setLoading(null);

    if (!result.success) {
      setError(result.error.message);
      // The one field that can be skipped on screen but is required by the
      // city gate: take them back to it rather than leave them guessing.
      const details = result.error.details as { field?: string } | undefined;
      if (details?.field === 'city') setStep(2);
      return;
    }

    try {
      localStorage.removeItem(draftKey(userId));
    } catch {
      // Nothing to clean up.
    }

    if (result.data.waitlist) {
      setWaitlist(result.data.waitlist);
      return;
    }

    clearStoredInviteCode();
    router.push(destination === 'verify' ? '/verify/selfie' : '/discover');
    router.refresh();
  }

  if (waitlist) {
    return <WaitlistCard {...waitlist} />;
  }

  return (
    <Card className="w-full max-w-lg">
      <CardHeader
        title={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}
        description="About a minute. Everything else can wait until you're ready."
      />

      <div className="mb-6 flex gap-1" role="presentation">
        {STEPS.map((label, i) => (
          <div
            key={label}
            className={`h-1 flex-1 rounded-full transition-colors ${
              i <= step ? 'bg-primary' : 'bg-warm-200 dark:bg-warm-400/20'
            }`}
          />
        ))}
      </div>

      {error ? (
        <div role="alert" className="mb-4 rounded-xl border border-red-200/50 bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-950/50 dark:text-red-300">
          {error}
        </div>
      ) : null}

      <div className="space-y-5">
        {step === 0 ? (
          <>
            <div>
              <Label>Your photo</Label>
              <p className="mb-2 text-xs text-muted-foreground">
                A clear, recent photo of your face — it&apos;s what verification matches you to.
              </p>
              <PhotoUpload
                photos={form.photos}
                blurredPhotoIndices={[]}
                canControlBlur={false}
                onChange={(photos) => update('photos', photos)}
                onBlurIndicesChange={() => undefined}
              />
            </div>
            <div>
              <Label htmlFor="name">First name</Label>
              <Input
                id="name"
                required
                autoComplete="given-name"
                placeholder="How should others see you?"
                value={form.name}
                onChange={(e) => update('name', e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="birthDate">Date of birth</Label>
              <Input
                id="birthDate"
                type="date"
                required
                autoComplete="bday"
                value={form.birthDate}
                onChange={(e) => update('birthDate', e.target.value)}
              />
            </div>
            <div>
              <Label>Gender</Label>
              <SingleSelectChips
                options={GENDERS.map((g) => ({ value: g.value, label: g.label }))}
                value={form.gender || null}
                onChange={(v) => update('gender', v)}
              />
            </div>
          </>
        ) : null}

        {step === 1 ? (
          <>
            <p className="text-sm text-muted-foreground">
              This shows on your profile so people know your intent straight away.
            </p>
            <SingleSelectChips
              options={INTENT_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: o.description }))}
              value={form.relationshipGoal || null}
              onChange={(v) => update('relationshipGoal', v)}
            />
          </>
        ) : null}

        {step === 2 ? (
          <>
            <p className="text-sm text-muted-foreground">Optional — skip any of it and add it later.</p>
            <div>
              <Label>Nationality</Label>
              <SingleSelectChips
                options={NATIONALITIES.map((n) => ({ value: n.code, label: n.label }))}
                value={form.nationality || null}
                onChange={(v) => update('nationality', v)}
              />
            </div>
            <div>
              <Label>Languages you&apos;re comfortable chatting in</Label>
              <ChipSelect
                options={LANGUAGES}
                value={form.languages}
                onChange={(v) => update('languages', v)}
                max={MAX_PROFILE_LANGUAGES}
              />
            </div>
            <div>
              <Label htmlFor="city">City</Label>
              <Input
                id="city"
                autoComplete="address-level2"
                placeholder="Dubai, Riyadh, Manama..."
                value={form.city}
                onChange={(e) => update('city', e.target.value)}
              />
            </div>
          </>
        ) : null}

        {step === 3 ? (
          <>
            <p className="text-sm">
              Only verified profiles appear in Discover. It takes one selfie.
            </p>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                <strong className="text-foreground">Why:</strong> so everyone you meet here is a real
                person, and so are you to them.
              </li>
              <li>
                <strong className="text-foreground">What we do:</strong> match your selfie to the photo
                you just added.
              </li>
              <li>
                <strong className="text-foreground">Who sees it:</strong> nobody. The selfie is kept
                in private storage and is never shown on your profile.
              </li>
              <li>
                <strong className="text-foreground">Cost:</strong> free, always.
              </li>
            </ul>
          </>
        ) : null}
      </div>

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        {step > 0 ? (
          <Button variant="outline" onClick={() => setStep((s) => s - 1)} className="flex-1" disabled={loading !== null}>
            Back
          </Button>
        ) : null}

        {step < STEPS.length - 1 ? (
          <>
            {step === 2 ? (
              <Button variant="ghost" onClick={() => setStep(3)} className="flex-1">
                Skip
              </Button>
            ) : null}
            <Button className="flex-1" disabled={!canProceed} onClick={() => setStep((s) => s + 1)}>
              Continue
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="outline"
              className="flex-1"
              loading={loading === 'later'}
              disabled={loading !== null}
              onClick={() => void finish('later')}
            >
              Maybe later
            </Button>
            <Button
              className="flex-1"
              loading={loading === 'verify'}
              disabled={loading !== null}
              onClick={() => void finish('verify')}
            >
              Verify now
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}
