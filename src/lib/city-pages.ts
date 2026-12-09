import { db } from '@/lib/db';
import { ttlCached } from '@/lib/ttl-cache';
import { languageLabel } from '@/lib/constants/languages';

export type CommunityPage = {
  slug: string;
  name: string;
  /** Nationality code a member lists, matched against profiles. */
  nationality: string;
  intro: string;
};

export type CityPage = {
  slug: string;
  /** How members write it in their profile; matched case-insensitively. */
  city: string;
  name: string;
  country: string;
  intro: string;
  communities: CommunityPage[];
};

/**
 * Only places and communities we can say something specific and true about get
 * a page. A page is added by writing its own copy here, never by looping over a
 * list of names — thin, near-identical pages are what search engines penalise.
 */
export const CITY_PAGES: CityPage[] = [
  {
    slug: 'dubai',
    city: 'Dubai',
    name: 'Dubai',
    country: 'AE',
    intro:
      'Dubai is a city where almost everyone comes from somewhere else, and dating there means sorting out what people mean by "serious" before you ever meet. Mayla verifies every member with a face match, shows each person\'s intent on their profile, and runs events so a first meeting can be a room of other verified members instead of a stranger across a table.',
    communities: [
      {
        slug: 'filipino-expats',
        name: 'Filipino expats in Dubai',
        nationality: 'PH',
        intro:
          'Filipinos are one of the largest communities in the UAE, and many are tired of apps where nobody is who they say. Here every profile is verified, you can chat in Filipino or English, and Tagalog speakers are shown first to people who list it.',
      },
      {
        slug: 'indian-professionals',
        name: 'Indian professionals in Dubai',
        nationality: 'IN',
        intro:
          'For Indian professionals in Dubai looking for a partner rather than a pastime: profiles say up front whether someone is marriage-minded, long-term or still working it out, and you can list the languages you are comfortable in — Hindi, Malayalam, Tamil, Urdu or English.',
      },
    ],
  },
  {
    slug: 'abu-dhabi',
    city: 'Abu Dhabi',
    name: 'Abu Dhabi',
    country: 'AE',
    intro:
      'Abu Dhabi is smaller and quieter than Dubai, which makes a verified, intent-first approach matter more: a smaller pool means every unverified or insincere profile is a larger share of what you see. Mayla only shows face-matched members and lets you filter by what you are really looking for.',
    communities: [],
  },
  {
    slug: 'riyadh',
    city: 'Riyadh',
    name: 'Riyadh',
    country: 'SA',
    intro:
      'Riyadh is changing quickly, and so are the ways people meet. Mayla is built for people who want introductions that feel safe and respectful: verified members, women who can choose to message first, and a Ramadan mode that lets you step back — or search only for marriage — for the month.',
    communities: [],
  },
];

export function findCityPage(slug: string): CityPage | undefined {
  return CITY_PAGES.find((page) => page.slug === slug);
}

/** Below this many verified members a page says so and asks search engines to skip it. */
export const MIN_MEMBERS_TO_INDEX = 25;

export type PageStats = {
  members: number;
  topLanguages: string[];
  events: { id: string; title: string; startsAt: Date }[];
};

export const pageStats = ttlCached(5 * 60 * 1000, loadPageStats);

async function loadPageStats(city: string, nationality?: string): Promise<PageStats> {
  const nationalityFilter = nationality ?? null;

  const [counts, languages, events] = await Promise.all([
    db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM profiles p JOIN users u ON u.id = p."userId"
      WHERE lower(p.city) = lower(${city}) AND u.verified AND u."onboardingCompleted" AND u."suspendedAt" IS NULL
        AND p."profilePaused" = false
        AND (${nationalityFilter}::text IS NULL OR p.nationality = ${nationalityFilter})`,
    db.$queryRaw<{ code: string; n: bigint }[]>`
      SELECT lang.code, count(*) AS n
      FROM profiles p JOIN users u ON u.id = p."userId",
           LATERAL jsonb_array_elements_text(p.languages) AS lang(code)
      WHERE lower(p.city) = lower(${city}) AND u.verified AND u."onboardingCompleted" AND u."suspendedAt" IS NULL
        AND (${nationalityFilter}::text IS NULL OR p.nationality = ${nationalityFilter})
      GROUP BY lang.code ORDER BY n DESC LIMIT 4`,
    db.communityEvent.findMany({
      where: { city: { equals: city, mode: 'insensitive' }, startsAt: { gt: new Date() } },
      orderBy: { startsAt: 'asc' },
      take: 3,
      select: { id: true, title: true, startsAt: true },
    }),
  ]);

  return {
    members: Number(counts[0]?.n ?? 0),
    topLanguages: languages.map((row) => languageLabel(row.code)),
    events,
  };
}
