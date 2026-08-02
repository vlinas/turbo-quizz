-- Raise default AI generation limit from 3 to 10
ALTER TABLE "AiUsage" ALTER COLUMN "generation_limit" SET DEFAULT 10;

-- Bump existing shops still on the old default
UPDATE "AiUsage" SET "generation_limit" = 10 WHERE "generation_limit" = 3;
