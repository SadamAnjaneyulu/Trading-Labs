-- CreateTable
CREATE TABLE "RuleReading" (
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "base" DOUBLE PRECISION NOT NULL,
    "value" DOUBLE PRECISION,
    "pending" DOUBLE PRECISION,
    "pendingSince" TIMESTAMP(3),
    "changedAt" TIMESTAMP(3),

    CONSTRAINT "RuleReading_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "RuleReading_url_idx" ON "RuleReading"("url");
