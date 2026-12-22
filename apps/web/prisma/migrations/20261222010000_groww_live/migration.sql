-- Groww replaces Dhan on the desk. The Dhan tables are left in place, so nothing already recorded is deleted.
-- CreateTable
CREATE TABLE "GrowwConnection" (
    "userId" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "encrypted" TEXT,
    "masked" TEXT NOT NULL,
    "session" TEXT,
    "sessionEnds" TIMESTAMPTZ(3),
    "depth" TEXT,
    "underlying" TEXT,
    "expiries" TEXT[],
    "expiryDay" TEXT NOT NULL,
    "nextAt" TIMESTAMPTZ(3),
    "claim" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "lastSample" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "GrowwConnection_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "GrowwRecording" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "clock" TEXT NOT NULL,
    "first" TIMESTAMPTZ(3) NOT NULL,
    "last" TIMESTAMPTZ(3) NOT NULL,
    "samples" INTEGER NOT NULL,
    "csv" TEXT,
    "digest" TEXT,
    "sealed" BOOLEAN NOT NULL DEFAULT false,
    "savedAt" TIMESTAMPTZ(3),

    CONSTRAINT "GrowwRecording_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GrowwConnection_generation_key" ON "GrowwConnection"("generation");

-- CreateIndex
CREATE INDEX "GrowwRecording_userId_kind_first_idx" ON "GrowwRecording"("userId", "kind", "first");

-- CreateIndex
CREATE INDEX "GrowwRecording_userId_savedAt_idx" ON "GrowwRecording"("userId", "savedAt");

-- AddForeignKey
ALTER TABLE "GrowwConnection" ADD CONSTRAINT "GrowwConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GrowwRecording" ADD CONSTRAINT "GrowwRecording_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
