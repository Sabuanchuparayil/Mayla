import Link from 'next/link';
import { LegalPage } from '@/components/legal/legal-page';
import { Button } from '@/components/ui/button';
import { MIN_MEMBERS_TO_INDEX, type PageStats } from '@/lib/city-pages';

export function CityPageView({
  title,
  intro,
  stats,
  where,
  siblings,
}: {
  title: string;
  intro: string;
  stats: PageStats;
  where: string;
  siblings: { href: string; label: string }[];
}) {
  const young = stats.members < MIN_MEMBERS_TO_INDEX;

  return (
    <LegalPage title={title} intro={intro}>
      <section>
        <h2>Who is here</h2>
        {young ? (
          <p>
            Mayla is just opening in {where}. Every member is verified, so the community starts small
            and honest rather than large and unchecked. Join now and be among the first people others
            find.
          </p>
        ) : (
          <>
            <p>
              <strong>{stats.members.toLocaleString()}</strong> verified members in {where}
              {stats.topLanguages.length > 0 ? `, chatting mostly in ${stats.topLanguages.join(', ')}` : ''}.
            </p>
          </>
        )}
        <div className="mt-4">
          <Button href="/signup">Get started</Button>
        </div>
      </section>

      {stats.events.length > 0 ? (
        <section>
          <h2>Coming up</h2>
          <ul>
            {stats.events.map((event) => (
              <li key={event.id}>
                {event.title} — {event.startsAt.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <h2>How Mayla works here</h2>
        <ul>
          <li>Every member is face-matched to their photo before they appear.</li>
          <li>Each profile shows the person&apos;s intent, so you do not have to guess.</li>
          <li>Women message free, always — and can choose to message first.</li>
          <li>You can block or report anyone instantly. See our <Link href="/safety" className="underline">safety page</Link>.</li>
        </ul>
      </section>

      {siblings.length > 0 ? (
        <section>
          <h2>More</h2>
          <ul>
            {siblings.map((sibling) => (
              <li key={sibling.href}>
                <Link href={sibling.href} className="underline">{sibling.label}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </LegalPage>
  );
}
