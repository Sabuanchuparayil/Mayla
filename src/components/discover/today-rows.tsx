import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { TodayRow } from '@/lib/today';

/** Up to three things worth doing now. Renders nothing when there are none. */
export function TodayRows({ rows }: { rows: TodayRow[] }) {
  if (rows.length === 0) return null;

  return (
    <section aria-label="Today" className="space-y-2">
      <h2 className="text-sm font-semibold text-muted-foreground">Today</h2>
      <Card className="divide-y divide-card-border p-0">
        {rows.map((row) => (
          <div key={row.key} className="flex items-center justify-between gap-3 px-4 py-3">
            <p className="text-sm">{row.text}</p>
            <Button href={row.href} size="sm" variant={row.key === 'verify' ? 'primary' : 'outline'}>
              {row.cta}
            </Button>
          </div>
        ))}
      </Card>
    </section>
  );
}
