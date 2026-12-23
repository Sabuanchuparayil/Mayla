import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CityPageView } from '@/components/legal/city-page-view';
import { MIN_MEMBERS_TO_INDEX, findCityPage, pageStats } from '@/lib/city-pages';


type Params = { params: Promise<{ city: string; community: string }> };

async function resolve(params: Params['params']) {
  const { city, community } = await params;
  const page = findCityPage(city);
  const group = page?.communities.find((c) => c.slug === community);
  return page && group ? { page, group } : null;
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const found = await resolve(params);
  if (!found) return {};
  const stats = await pageStats(found.page.city, found.group.nationality).catch(() => null);

  return {
    title: `${found.group.name} — Mayla`,
    description: found.group.intro.slice(0, 155),
    alternates: { canonical: `/${found.page.slug}/${found.group.slug}` },
    robots: { index: (stats?.members ?? 0) >= MIN_MEMBERS_TO_INDEX },
  };
}

export default async function CommunityPage({ params }: Params) {
  const found = await resolve(params);
  if (!found) notFound();

  const stats = await pageStats(found.page.city, found.group.nationality).catch(() => ({
    members: 0,
    topLanguages: [],
    events: [],
  }));

  return (
    <CityPageView
      title={found.group.name}
      intro={found.group.intro}
      stats={stats}
      where={found.page.name}
      siblings={[{ href: `/${found.page.slug}`, label: `Mayla in ${found.page.name}` }]}
    />
  );
}
