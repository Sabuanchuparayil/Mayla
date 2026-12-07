-- Bans used to reset onboardingCompleted instead of setting suspendedAt, which
-- the app now treats as the ban marker. Carry those accounts over: someone with
-- a reviewed report, a completed profile form and onboarding switched off could
-- only have got there through a ban (an unfinished signup cannot be reported).
UPDATE "users" u
SET "suspendedAt" = NOW()
WHERE u."suspendedAt" IS NULL
  AND u."onboardingCompleted" = false
  AND EXISTS (SELECT 1 FROM "user_reports" r WHERE r."reportedId" = u."id" AND r."status" = 'REVIEWED')
  AND EXISTS (SELECT 1 FROM "profiles" p WHERE p."userId" = u."id" AND p."birthDate" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "waitlist_entries" w WHERE w."userId" = u."id");
