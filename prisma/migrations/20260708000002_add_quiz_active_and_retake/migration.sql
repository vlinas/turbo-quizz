-- Active/draft toggle and customer retake setting for quizzes
ALTER TABLE "Quiz" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Quiz" ADD COLUMN "allow_retake" BOOLEAN NOT NULL DEFAULT true;
