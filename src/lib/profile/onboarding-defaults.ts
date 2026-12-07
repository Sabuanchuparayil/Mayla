import { db } from '@/lib/db';

/** The form fields the saved profile can seed; everything else starts blank. */
export type OnboardingDefaults = {
  name?: string;
  birthDate?: string;
  gender?: string;
  nationality?: string;
  languages?: string[];
  education?: string;
  jobTitle?: string;
  industry?: string;
  relationshipGoal?: string;
  lifestyle?: string[];
  interests?: string[];
  smoking?: string;
  drinking?: string;
  exercise?: string;
  height?: string;
  photos?: string[];
  personalityPrompts?: { prompt: string; answer: string }[];
  city?: string;
};

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function promptArray(value: unknown): { prompt: string; answer: string }[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is { prompt: string; answer: string } =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as { prompt?: unknown }).prompt === 'string' &&
      typeof (entry as { answer?: unknown }).answer === 'string',
  );
}

/** The YYYY-MM-DD an <input type="date"> expects; the column holds an instant. */
function dateInput(value: Date | null): string | undefined {
  return value ? value.toISOString().slice(0, 10) : undefined;
}

/**
 * The answers PUT /api/users/me saved to Profile. A waitlisted person's profile
 * is written even though admission is withheld, so they come back to their own
 * answers and photos instead of a blank form.
 */
export async function getOnboardingDefaults(user: {
  id: string;
  name: string | null;
}): Promise<OnboardingDefaults> {
  const profile = await db.profile.findUnique({ where: { userId: user.id } });
  if (!profile) return { name: user.name || undefined };

  return {
    name: profile.displayName || user.name || undefined,
    birthDate: dateInput(profile.birthDate),
    gender: profile.gender ?? undefined,
    nationality: profile.nationality ?? undefined,
    languages: stringArray(profile.languages),
    education: profile.education ?? undefined,
    jobTitle: profile.jobTitle ?? undefined,
    industry: profile.industry ?? undefined,
    relationshipGoal: profile.relationshipGoal ?? undefined,
    lifestyle: stringArray(profile.lifestyle),
    interests: stringArray(profile.interests),
    smoking: profile.smoking ?? undefined,
    drinking: profile.drinking ?? undefined,
    exercise: profile.exercise ?? undefined,
    height: profile.height === null ? undefined : String(profile.height),
    // The local upload fallback hands back blob: URLs, which only live as long
    // as the tab that made them — not a photo anyone still has.
    photos: stringArray(profile.photos).filter((photo) => !photo.startsWith('blob:')),
    personalityPrompts: promptArray(profile.personalityPrompts),
    city: profile.city ?? undefined,
  };
}
