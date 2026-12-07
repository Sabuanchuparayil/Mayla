import Link from 'next/link';
import { GentlemanScoreCard } from '@/components/profile/gentleman-score-card';
import { ProfileEditor } from '@/components/profile/profile-editor';

const links = [
  { href: '/settings', label: 'Settings' },
  { href: '/gifts', label: 'Gifts' },
  { href: '/nearby', label: 'Nearby' },
];

export default function ProfilePage() {
  return (
    <div className="space-y-6">
      <nav aria-label="Profile sections" className="flex flex-wrap gap-2">
        {links.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="rounded-full border border-card-border px-4 py-2 text-sm font-medium hover:bg-warm-200/50 dark:hover:bg-warm-400/10"
          >
            {link.label}
          </Link>
        ))}
      </nav>
      <GentlemanScoreCard />
      <ProfileEditor />
    </div>
  );
}
