import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CityPageView } from '@/components/legal/city-page-view';
import { CITY_PAGES, MIN_MEMBERS_TO_INDEX, findCityPage, pageStats } from '@/lib/city-pages';

// Rendered per request (the build has no database); pageStats caches for minutes.

type Params = { params: Promise<{ city: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const page = findCityPage((await params).city);
  if (!page) return {};
  const stats = await pageStats(page.city).catch(() => null);

  return {
    title: `Verified dating in ${page.name} — Mayla`,
    description: `Meet verified people in ${page.name} who are clear about what they are looking for.`,
    alternates: { canonical: `/${page.slug}` },
    // A page with almost no members is thin content; let it exist for people
    // who follow a link, but not for search results.
    robots: { index: (stats?.members ?? 0) >= MIN_MEMBERS_TO_INDEX },
  };
}

export default async function CityPage({ params }: Params) {
  const page = findCityPage((await params).city);
  if (!page) notFound();

  const stats = await pageStats(page.city).catch(() => ({ members: 0, topLanguages: [], events: [] }));

  return (
    <CityPageView
      title={`Verified dating in ${page.name}`}
      intro={page.intro}
      stats={stats}
      where={page.name}
      siblings={[
        ...page.communities.map((c) => ({ href: `/${page.slug}/${c.slug}`, label: c.name })),
        ...CITY_PAGES.filter((other) => other.slug !== page.slug).map((other) => ({ href: `/${other.slug}`, label: `Mayla in ${other.name}` })),
      ]}
    />
  );
}
