-- CreateTable
CREATE TABLE "DhanConnection" (
    "userId" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "encrypted" TEXT,
    "masked" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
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

    CONSTRAINT "DhanConnection_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "DhanRecording" (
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

    CONSTRAINT "DhanRecording_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DhanConnection_generation_key" ON "DhanConnection"("generation");

-- CreateIndex
CREATE INDEX "DhanRecording_userId_kind_first_idx" ON "DhanRecording"("userId", "kind", "first");

-- CreateIndex
CREATE INDEX "DhanRecording_userId_savedAt_idx" ON "DhanRecording"("userId", "savedAt");

-- AddForeignKey
ALTER TABLE "DhanConnection" ADD CONSTRAINT "DhanConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DhanRecording" ADD CONSTRAINT "DhanRecording_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
