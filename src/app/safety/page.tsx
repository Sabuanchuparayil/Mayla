import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/legal-page';
import { db } from '@/lib/db';
import { ttlCached } from '@/lib/ttl-cache';

export const metadata: Metadata = {
  title: 'Safety — Mayla',
  description: 'How Mayla verifies people, what happens when someone behaves badly, and the numbers behind both.',
};

// Live counts, read per request (the build has no database to read them from)
// and cached in-process for an hour so a popular link is not a query per view.
export const dynamic = 'force-dynamic';

const transparencyNumbers = ttlCached(60 * 60 * 1000, async () => {
  try {
    const [verified, reports, reviewed, suspended] = await Promise.all([
      db.user.count({ where: { verified: true, suspendedAt: null } }),
      db.userReport.count(),
      db.userReport.count({ where: { status: { not: 'PENDING' } } }),
      db.user.count({ where: { suspendedAt: { not: null } } }),
    ]);
    return { verified, reports, reviewed, suspended };
  } catch {
    return null;
  }
});

export default async function SafetyPage() {
  const numbers = await transparencyNumbers();

  return (
    <LegalPage
      title="Safety on Mayla"
      intro="We would rather tell you exactly what we do, and what we don't, than make promises we can't keep."
    >
      <section>
        <h2>Verification</h2>
        <p>
          Only verified profiles appear in Discover. To verify, you take one selfie and we match
          it to the photo you added to your profile. Verification is free and always will be:
          trust is not something you can buy.
        </p>
        <p>
          <strong>What it does not do yet:</strong> it is a face match, not a liveness check. It
          shows the selfie and your profile photo are the same face; it does not prove a camera
          captured the selfie in that moment. A determined person could try to get past it with
          someone else&apos;s photos, which is why reporting matters. Liveness checking is the next
          upgrade, and we will say so here when it ships.
        </p>
        <p>We delete your selfie as soon as the check has finished. We keep the result, not the face.</p>
      </section>

      <section>
        <h2>If someone makes you uncomfortable</h2>
        <ul>
          <li>
            <strong>Block</strong> anyone, any time, from their profile or your chat. It takes effect
            immediately: you will not see each other, match, or message again.
          </li>
          <li>
            <strong>Report</strong> them with a reason. Reports are reviewed by a person, and a
            confirmed ban suspends the account so it disappears from Discover, matches and chat.
          </li>
          <li>
            <strong>Women message first, if you prefer.</strong> You can turn on Ladies First in your
            settings so men cannot start a conversation with you.
          </li>
          <li>
            <strong>Hide from people you know.</strong> Contact hiding keeps your profile away from
            people in your phone contacts.
          </li>
        </ul>
        <p>
          Moderation is currently English-first. We are building the team to review reports in
          Arabic and in the community languages people use here, and we will not claim otherwise
          until we have.
        </p>
      </section>

      <section>
        <h2>What we promise on price</h2>
        <ul>
          <li>Nobody pays to reply to a message. Women message free, always.</li>
          <li>Verification is never charged for.</li>
          <li>There are no ads.</li>
        </ul>
      </section>

      <section>
        <h2>Meeting in person</h2>
        <p>
          Verification lowers risk; it does not remove it. Meet somewhere public, tell a friend where
          you are going, and leave if anything feels wrong. Mayla events are an easy first step:
          you arrive among other verified members.
        </p>
      </section>

      {numbers ? (
        <section>
          <h2>The numbers</h2>
          <p>Live figures, updated hourly.</p>
          <ul>
            <li>{numbers.verified.toLocaleString()} verified members</li>
            <li>{numbers.reports.toLocaleString()} reports received</li>
            <li>{numbers.reviewed.toLocaleString()} of them reviewed by a person</li>
            <li>{numbers.suspended.toLocaleString()} accounts suspended</li>
          </ul>
        </section>
      ) : null}
    </LegalPage>
  );
}
