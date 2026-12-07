import { requireServerUser, requireOnboardingComplete } from '@/lib/auth/server';
import { OnboardingForm } from '@/components/auth/onboarding-form';
import { WaitlistCard } from '@/components/auth/waitlist-card';
import { getWaitlistStatus } from '@/lib/city-gate';
import { getOnboardingDefaults } from '@/lib/profile/onboarding-defaults';

export const dynamic = 'force-dynamic';

export default async function OnboardingPage() {
  const user = await requireServerUser();
  await requireOnboardingComplete(user, '/onboarding');

  // Signing in again is how a waitlisted person checks their place, so show it
  // rather than the form they already filled in.
  const waitlist = await getWaitlistStatus(user.id);
  if (waitlist) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <WaitlistCard {...waitlist} />
      </div>
    );
  }

  // The profile saved while waiting is the same profile: start the form from it
  // so someone admitted later edits their answers instead of retyping them, and
  // keeps the photos they already uploaded.
  const defaults = await getOnboardingDefaults(user);

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <OnboardingForm userId={user.id} defaults={defaults} />
    </div>
  );
}
