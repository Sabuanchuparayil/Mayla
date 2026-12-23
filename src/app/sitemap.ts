import type { MetadataRoute } from 'next';
import { getAppBaseUrl } from '@/lib/app-url';
import { CITY_PAGES, MIN_MEMBERS_TO_INDEX, pageStats } from '@/lib/city-pages';

export const dynamic = 'force-dynamic';

/** Only pages worth indexing: the home, the policy pages, and places with enough members to say something real. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = getAppBaseUrl();
  const entries: MetadataRoute.Sitemap = ['', '/safety', '/privacy'].map((path) => ({ url: `${base}${path}` }));

  for (const page of CITY_PAGES) {
    const city = await pageStats(page.city).catch(() => null);
    if (city && city.members >= MIN_MEMBERS_TO_INDEX) entries.push({ url: `${base}/${page.slug}` });
    for (const group of page.communities) {
      const stats = await pageStats(page.city, group.nationality).catch(() => null);
      if (stats && stats.members >= MIN_MEMBERS_TO_INDEX) entries.push({ url: `${base}/${page.slug}/${group.slug}` });
    }
  }
  return entries;
}
