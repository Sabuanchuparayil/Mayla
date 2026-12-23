'use client';

import { useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';

const key = (id: string) => `mayla:coach:${id}`;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isDismissed(id: string): boolean {
  try {
    return localStorage.getItem(key(id)) === '1';
  } catch {
    return false;
  }
}

/**
 * Explains a differentiating feature the first time it is on screen, then never
 * again. Squads, vouching and the Gentleman Score are the concepts people have
 * not met elsewhere; everything else should be self-evident.
 */
export function CoachMark({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  // Server render and first client render agree (not dismissed → hidden), so a
  // person who already dismissed it never sees it flash.
  const dismissed = useSyncExternalStore(
    subscribe,
    () => isDismissed(id),
    () => true,
  );
  if (dismissed) return null;

  function dismiss() {
    try {
      localStorage.setItem(key(id), '1');
    } catch {
      // Not remembered, but still closed for this visit via the notification below.
    }
    listeners.forEach((listener) => listener());
  }

  return (
    <aside
      role="note"
      aria-label={title}
      className="mb-4 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm"
    >
      <p className="font-semibold">{title}</p>
      <div className="mt-1 text-muted-foreground">{children}</div>
      <Button size="sm" variant="ghost" className="mt-2" onClick={dismiss}>
        Got it
      </Button>
    </aside>
  );
}
