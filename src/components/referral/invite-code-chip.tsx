'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api/client';

/**
 * Where an invite code is entered once signup is behind someone: a chip, not a
 * field in the way of making an account. People who arrive from an invite link
 * never see it — their code was applied for them.
 */
export function InviteCodeChip() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [saving, setSaving] = useState(false);

  if (done) return <p className="text-sm text-emerald-600">Invite applied — thanks for joining through a friend.</p>;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-full border border-card-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-warm-200/50"
      >
        Got an invite code?
      </button>
    );
  }

  async function apply() {
    setSaving(true);
    setMessage('');
    const result = await apiFetch('/api/referral/apply', {
      method: 'POST',
      body: JSON.stringify({ code: code.trim().toUpperCase() }),
    });
    setSaving(false);
    if (result.success) setDone(true);
    else setMessage(result.error.message);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        aria-label="Invite code"
        placeholder="SARA7K2M"
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase())}
        className="w-36 rounded-full border border-warm-300 bg-transparent px-3 py-1.5 text-sm dark:border-warm-400/20"
      />
      <Button size="sm" loading={saving} disabled={code.trim().length < 4} onClick={() => void apply()}>
        Apply
      </Button>
      {message ? <p className="w-full text-xs text-red-600">{message}</p> : null}
    </div>
  );
}
