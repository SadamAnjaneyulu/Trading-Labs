-- CreateTable
CREATE TABLE "RulePage" (
    "url" TEXT NOT NULL,
    "numbers" JSONB NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "readAt" TIMESTAMP(3),
    "changedAt" TIMESTAMP(3),
    "added" JSONB,
    "removed" JSONB,
    "error" TEXT,

    CONSTRAINT "RulePage_pkey" PRIMARY KEY ("url")
);
