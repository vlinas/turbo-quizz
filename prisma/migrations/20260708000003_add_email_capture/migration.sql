-- Optional email capture before quiz results
ALTER TABLE "Quiz" ADD COLUMN "email_capture" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "QuizSession" ADD COLUMN "customer_email" TEXT;
