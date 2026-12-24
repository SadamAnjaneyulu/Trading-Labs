-- The stocks a stock exam uses, stored before it starts. Nothing else changes.
ALTER TABLE "FinalExam" ADD COLUMN "stocks" JSONB NOT NULL DEFAULT '[]';
