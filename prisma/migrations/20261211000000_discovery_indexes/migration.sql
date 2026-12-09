-- The "no location" Discover fallback lists the most recently active profiles;
-- without this it sorts the whole table on every request.
CREATE INDEX "profiles_updatedAt_idx" ON "profiles"("updatedAt");
