import { Prisma } from '@/generated/prisma/client';
import { db } from '@/lib/db';
import { isRamadan } from '@/lib/ramadan';

export type NearbyProfile = {
  userId: string;
  displayName: string;
  bio: string | null;
  city: string | null;
  country: string;
  distanceMeters: number;
  latitude: number | null;
  longitude: number | null;
};

export type ProfileCoords = { lat: number; lng: number };

let postgisAvailable: boolean | null = null;

async function hasPostGIS(): Promise<boolean> {
  if (postgisAvailable !== null) return postgisAvailable;

  try {
    const rows = await db.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM pg_extension
        WHERE extname = 'postgis'
      ) AS exists
    `;
    postgisAvailable = rows[0]?.exists ?? false;
  } catch {
    postgisAvailable = false;
  }

  return postgisAvailable;
}

/** Resolve effective search coordinates (travel mode overrides home location). */
export async function getEffectiveProfileCoords(userId: string): Promise<ProfileCoords | null> {
  if (await hasPostGIS()) {
    const rows = await db.$queryRaw<
      { lat: number | null; lng: number | null; travelLat: number | null; travelLng: number | null; travelModeEnabled: boolean }[]
    >`
      SELECT
        p."travelModeEnabled" AS "travelModeEnabled",
        ST_Y(p."travelLocation"::geometry) AS "travelLat",
        ST_X(p."travelLocation"::geometry) AS "travelLng",
        ST_Y(p.location::geometry) AS lat,
        ST_X(p.location::geometry) AS lng
      FROM profiles p
      WHERE p."userId" = ${userId}
      LIMIT 1
    `;

    const row = rows[0];
    if (!row) return null;

    if (row.travelModeEnabled && row.travelLat != null && row.travelLng != null) {
      return { lat: row.travelLat, lng: row.travelLng };
    }
    if (row.lat != null && row.lng != null) {
      return { lat: row.lat, lng: row.lng };
    }
  }

  const rows = await db.$queryRaw<
    { lat: number | null; lng: number | null; travelLat: number | null; travelLng: number | null; travelModeEnabled: boolean }[]
  >`
    SELECT
      p."travelModeEnabled" AS "travelModeEnabled",
      p."travelLatitude" AS "travelLat",
      p."travelLongitude" AS "travelLng",
      p.latitude AS lat,
      p.longitude AS lng
    FROM profiles p
    WHERE p."userId" = ${userId}
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) return null;

  if (row.travelModeEnabled && row.travelLat != null && row.travelLng != null) {
    return { lat: row.travelLat, lng: row.travelLng };
  }
  if (row.lat != null && row.lng != null) {
    return { lat: row.lat, lng: row.lng };
  }

  return null;
}

/** Update profile coordinates; uses PostGIS geography when available. */
export async function syncProfileLocation(
  profileId: string,
  latitude: number,
  longitude: number,
): Promise<void> {
  if (await hasPostGIS()) {
    await db.$executeRaw`
      UPDATE profiles
      SET location = ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography,
          latitude = ${latitude},
          longitude = ${longitude},
          "updatedAt" = NOW()
      WHERE id = ${profileId}
    `;
    return;
  }

  await db.$executeRaw`
    UPDATE profiles
    SET latitude = ${latitude},
        longitude = ${longitude},
        "updatedAt" = NOW()
    WHERE id = ${profileId}
  `;
}

/** Update travel-mode coordinates; uses PostGIS geography when available. */
export async function syncTravelLocation(
  profileId: string,
  latitude: number | null,
  longitude: number | null,
): Promise<void> {
  if (latitude == null || longitude == null) {
    if (await hasPostGIS()) {
      await db.$executeRaw`
        UPDATE profiles
        SET "travelLocation" = NULL,
            "travelLatitude" = NULL,
            "travelLongitude" = NULL,
            "updatedAt" = NOW()
        WHERE id = ${profileId}
      `;
      return;
    }

    await db.$executeRaw`
      UPDATE profiles
      SET "travelLatitude" = NULL,
          "travelLongitude" = NULL,
          "updatedAt" = NOW()
      WHERE id = ${profileId}
    `;
    return;
  }

  if (await hasPostGIS()) {
    await db.$executeRaw`
      UPDATE profiles
      SET "travelLocation" = ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography,
          "travelLatitude" = ${latitude},
          "travelLongitude" = ${longitude},
          "updatedAt" = NOW()
      WHERE id = ${profileId}
    `;
    return;
  }

  await db.$executeRaw`
    UPDATE profiles
    SET "travelLatitude" = ${latitude},
        "travelLongitude" = ${longitude},
        "updatedAt" = NOW()
    WHERE id = ${profileId}
  `;
}

export type CandidateOptions = {
  /** Leave out people the viewer has already swiped on (the Discover deck). */
  excludeSwiped?: boolean;
};

/**
 * Who may be shown to this viewer at all, decided in the database. Blocks in
 * either direction, people whose contact lists overlap theirs, people who hold
 * their number in their contacts, the suspended, the paused and the unverified
 * never come back, so a LIMIT cannot be spent on rows that are thrown away
 * afterwards — and no per-request list of ids has to be loaded and sent back.
 */
function eligibility(viewerId: string, { excludeSwiped = false }: CandidateOptions): Prisma.Sql {
  // The correlated subqueries carry `OFFSET 0` on purpose: it stops the planner
  // flattening them into joins, which it picks badly when it expects few rows
  // (a nested loop that re-scans a whole table per candidate). As subplans each
  // one is a single index probe per candidate row.
  return Prisma.sql`
    AND p."userId" <> ${viewerId}
    AND p."profilePaused" = false
    ${
      isRamadan()
        ? Prisma.sql`
    AND p."ramadanMode" <> 'PAUSE'
    AND (p."ramadanMode" <> 'MARRIAGE_ONLY'
         OR COALESCE((SELECT v."relationshipGoal"::text FROM profiles v WHERE v."userId" = ${viewerId}), '') IN ('MARRIAGE', 'LIFE_PARTNER'))
    AND (p."relationshipGoal"::text IN ('MARRIAGE', 'LIFE_PARTNER')
         OR COALESCE((SELECT v."ramadanMode"::text FROM profiles v WHERE v."userId" = ${viewerId}), 'OFF') <> 'MARRIAGE_ONLY')`
        : Prisma.empty
    }
    AND EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = p."userId" AND u."onboardingCompleted" = true AND u.verified = true AND u."suspendedAt" IS NULL
      OFFSET 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM user_blocks b WHERE b."blockerId" = ${viewerId} AND b."blockedId" = p."userId" OFFSET 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM user_blocks b WHERE b."blockerId" = p."userId" AND b."blockedId" = ${viewerId} OFFSET 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM contact_hashes theirs
      WHERE theirs."userId" = p."userId"
        AND theirs."phoneHash" IN (SELECT "phoneHash" FROM contact_hashes WHERE "userId" = ${viewerId})
      OFFSET 0
    )
    AND NOT EXISTS (
      SELECT 1 FROM contact_hashes c
      WHERE c."userId" = p."userId"
        AND c."phoneHash" = (
          SELECT encode(sha256(convert_to(regexp_replace(me.phone, '[^0-9]', '', 'g'), 'UTF8')), 'hex')
          FROM users me WHERE me.id = ${viewerId} AND me.phone IS NOT NULL
        )
      OFFSET 0
    )
    ${
      // A hashed subplan: built once per request from the viewer's own swipes,
      // then one lookup per candidate. As a join it degraded to a nested loop.
      excludeSwiped
        ? Prisma.sql`AND p."userId" NOT IN (SELECT "toUserId" FROM swipes WHERE "fromUserId" = ${viewerId})`
        : Prisma.empty
    }`;
}

/** Haversine fallback for local dev without PostGIS. */
async function findNearbyProfilesHaversine(
  latitude: number,
  longitude: number,
  radiusMeters: number,
  viewerId: string,
  limit: number,
  options: CandidateOptions,
): Promise<NearbyProfile[]> {
  const lat = Prisma.sql`COALESCE(CASE WHEN p."travelModeEnabled" = true THEN p."travelLatitude" ELSE NULL END, p.latitude)`;
  const lng = Prisma.sql`COALESCE(CASE WHEN p."travelModeEnabled" = true THEN p."travelLongitude" ELSE NULL END, p.longitude)`;
  const distance = Prisma.sql`(
    6371000 * acos(LEAST(1.0, GREATEST(-1.0,
      cos(radians(${latitude})) * cos(radians(${lat})) * cos(radians(${lng}) - radians(${longitude}))
      + sin(radians(${latitude})) * sin(radians(${lat}))
    )))
  )`;

  return db.$queryRaw<NearbyProfile[]>`
    SELECT
      p."userId" AS "userId",
      p."displayName" AS "displayName",
      p.bio AS bio,
      p.city AS city,
      p.country AS country,
      ${lat} AS latitude,
      ${lng} AS longitude,
      ${distance} AS "distanceMeters"
    FROM profiles p
    WHERE ${lat} IS NOT NULL AND ${lng} IS NOT NULL
      AND ${distance} <= ${radiusMeters}
      ${eligibility(viewerId, options)}
    ORDER BY "distanceMeters" ASC
    LIMIT ${limit}
  `;
}

/**
 * Profiles within radius (meters) that this viewer may be shown, nearest first.
 * PostGIS in production, haversine for a local database without it.
 */
export async function findNearbyProfiles(
  latitude: number,
  longitude: number,
  radiusMeters: number,
  viewerId: string,
  limit = 20,
  options: CandidateOptions = {},
): Promise<NearbyProfile[]> {
  if (!(await hasPostGIS())) {
    return findNearbyProfilesHaversine(latitude, longitude, radiusMeters, viewerId, limit, options);
  }

  const point = Prisma.sql`ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography`;
  const columns = (location: Prisma.Sql) => Prisma.sql`
    p."userId" AS "userId",
    p."displayName" AS "displayName",
    p.bio AS bio,
    p.city AS city,
    p.country AS country,
    ST_Y(${location}::geometry) AS latitude,
    ST_X(${location}::geometry) AS longitude,
    ST_Distance(${location}, ${point}) AS "distanceMeters"`;

  try {
    // Nearest-first straight off each GiST index (`<->` with LIMIT is a
    // nearest-neighbour scan): it reads only as many rows as it takes to find
    // `limit` eligible ones, however many people nearby were already swiped on.
    // People travelling are located by their travel point, so they are a second
    // branch on that column's own index rather than a COALESCE that hides both.
    return await db.$queryRaw<NearbyProfile[]>`
      SELECT * FROM (
        (SELECT ${columns(Prisma.sql`p.location`)}
         FROM profiles p
         WHERE p.location IS NOT NULL
           AND NOT (p."travelModeEnabled" = true AND p."travelLocation" IS NOT NULL)
           AND ST_DWithin(p.location, ${point}, ${radiusMeters})
           ${eligibility(viewerId, options)}
         ORDER BY p.location <-> ${point}
         LIMIT ${limit})
        UNION ALL
        (SELECT ${columns(Prisma.sql`p."travelLocation"`)}
         FROM profiles p
         WHERE p."travelModeEnabled" = true AND p."travelLocation" IS NOT NULL
           AND ST_DWithin(p."travelLocation", ${point}, ${radiusMeters})
           ${eligibility(viewerId, options)}
         ORDER BY p."travelLocation" <-> ${point}
         LIMIT ${limit})
      ) nearby
      ORDER BY "distanceMeters" ASC
      LIMIT ${limit}
    `;
  } catch {
    return findNearbyProfilesHaversine(latitude, longitude, radiusMeters, viewerId, limit, options);
  }
}

/** Newest-active eligible profiles, for a viewer with no location to measure from. */
export async function findUnlocatedCandidates(
  viewerId: string,
  limit: number,
  options: CandidateOptions = {},
): Promise<string[]> {
  const rows = await db.$queryRaw<{ userId: string }[]>`
    SELECT p."userId" AS "userId"
    FROM profiles p
    WHERE true ${eligibility(viewerId, options)}
    ORDER BY p."updatedAt" DESC
    LIMIT ${limit}
  `;
  return rows.map((row) => row.userId);
}
