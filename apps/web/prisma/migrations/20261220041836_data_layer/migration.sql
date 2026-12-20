-- AlterTable
ALTER TABLE "Strategy" ADD COLUMN     "daysPerYear" INTEGER NOT NULL DEFAULT 252;

-- CreateTable
CREATE TABLE "Trade" (
    "id" BIGSERIAL NOT NULL,
    "strategyId" TEXT NOT NULL,
    "tsText" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "secs" INTEGER NOT NULL DEFAULT 0,
    "seq" INTEGER NOT NULL,
    "pnl" DOUBLE PRECISION NOT NULL,
    "mae" DOUBLE PRECISION,
    "mfe" DOUBLE PRECISION,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "strategyId" TEXT,
    "label" TEXT NOT NULL DEFAULT '',
    "grid" JSONB NOT NULL,
    "combinations" INTEGER NOT NULL,
    "dataset" JSONB NOT NULL,
    "resultsPath" TEXT,
    "returnsPath" TEXT,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Instrument" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "assetClass" TEXT NOT NULL,
    "exchange" TEXT NOT NULL DEFAULT '',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "timezone" TEXT NOT NULL,
    "sessionCutover" TEXT,
    "tickSize" DOUBLE PRECISION,
    "pointValue" DOUBLE PRECISION,
    "lotSize" DOUBLE PRECISION,
    "notes" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Instrument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Trade_strategyId_day_secs_seq_idx" ON "Trade"("strategyId", "day", "secs", "seq");

-- CreateIndex
CREATE INDEX "SearchRun_userId_createdAt_idx" ON "SearchRun"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Instrument_userId_market_symbol_key" ON "Instrument"("userId", "market", "symbol");

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "Strategy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchRun" ADD CONSTRAINT "SearchRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchRun" ADD CONSTRAINT "SearchRun_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "Strategy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Instrument" ADD CONSTRAINT "Instrument_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
