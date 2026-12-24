-- The final exam: who started it, on which days, and its one result. Everything here is added, nothing is removed.
CREATE TABLE "FinalExam" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "idea" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "firstDay" DATE NOT NULL,
    "lastDay" DATE,
    "days" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "resultId" TEXT,
    "different" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "satAt" TIMESTAMPTZ(3),

    CONSTRAINT "FinalExam_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FinalExam_userId_idea_source_key" ON "FinalExam"("userId", "idea", "source");
CREATE INDEX "FinalExam_userId_series_idx" ON "FinalExam"("userId", "series");
ALTER TABLE "FinalExam" ADD CONSTRAINT "FinalExam_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OosLook" ADD COLUMN "rule" TEXT;
ALTER TABLE "SearchRun" ADD COLUMN "note" TEXT;

-- Three runs of 24 Dec 2026 tested a band fade that was not the one asked for. Their results were still looked at, so they stay.
UPDATE "SearchRun" SET "note" = 'Wrong rule: not the band fade that was asked for'
WHERE "id" IN ('cmy0xnapu0007jt08emqr7rck', 'cmy0xnhwy000djt08g0ist66x', 'cmy0xo5s7000kjt08cgwhxdbx');
