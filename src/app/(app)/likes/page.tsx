import { LikesYouInbox } from '@/components/discover/likes-you-inbox';

export default function LikesPage() {
  return (
    <div className="space-y-6">
      <div className="animate-fade-up">
        <h1 className="font-[family-name:var(--font-playfair)] text-2xl font-semibold tracking-tight">
          Likes
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">People who liked you</p>
      </div>
      <LikesYouInbox />
    </div>
  );
}
