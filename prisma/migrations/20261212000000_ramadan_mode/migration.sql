CREATE TYPE "RamadanMode" AS ENUM ('OFF', 'PAUSE', 'MARRIAGE_ONLY');

ALTER TABLE "profiles"
  ADD COLUMN "ramadanMode" "RamadanMode" NOT NULL DEFAULT 'OFF',
  ADD COLUMN "ramadanChoiceYear" INTEGER;
