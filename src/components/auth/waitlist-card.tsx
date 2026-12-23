import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import type { WaitlistStatus } from '@/lib/city-gate';

export function WaitlistCard({ city, position }: WaitlistStatus) {
  return (
    <Card className="w-full max-w-lg">
      <CardHeader
        title="You're on the waitlist"
        description={`We keep a balance of women and men in every city, and ${city} isn't there yet.`}
      />
      <div className="space-y-3 px-6 pb-6 text-sm text-muted-foreground">
        <p>
          You&apos;re <strong className="text-foreground">#{position}</strong> in line for{' '}
          {city}. Your profile is saved and your place is held.
        </p>
        <p className="text-xs">
          We don&apos;t send email yet, so sign in again to check — you can finish
          onboarding as soon as {city} has room.
        </p>
        <Button href="/" variant="outline" className="w-full">
          Back to home
        </Button>
      </div>
    </Card>
  );
}
