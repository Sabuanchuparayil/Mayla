import Link from 'next/link';
import { DiscoverFeed } from '@/components/discover/discover-feed';
import { DiscoverSecondaryPanels } from '@/components/discover/discover-secondary-panels';
import { TodayRows } from '@/components/discover/today-rows';
import { Card } from '@/components/ui/card';
import { ProfileCompletenessBanner } from '@/components/profile/completeness-banner';
import { requireServerUser } from '@/lib/auth/server';
import { getTodayRows } from '@/lib/today';

export default async function DiscoverPage() {
  const user = await requireServerUser();
  const today = await getTodayRows(user.id, user.verified);

  return (
    <div className="space-y-6">
      <TodayRows rows={today} />
      <ProfileCompletenessBanner />
      <DiscoverFeed />
      <Card className="flex items-center justify-between gap-3 p-4">
        <div>
          <p className="text-sm font-medium">Better together</p>
          <p className="text-xs text-muted-foreground">
            Start a squad with friends and unlock perks as it grows.
          </p>
        </div>
        <Link
          href="/settings#squads"
          className="rounded-full border border-card-border px-4 py-2 text-xs font-medium hover:bg-warm-200/50"
        >
          Open squads
        </Link>
      </Card>
      <DiscoverSecondaryPanels />
    </div>
  );
}
