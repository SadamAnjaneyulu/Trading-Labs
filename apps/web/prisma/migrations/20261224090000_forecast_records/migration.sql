-- The forecasts the site showed, saved before their horizon ended, with the outcome filled in later.
CREATE TABLE "ForecastRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "instrument" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "asAt" TEXT NOT NULL,
    "horizonEnd" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "sdPoints" DOUBLE PRECISION NOT NULL,
    "upChance" DOUBLE PRECISION,
    "detail" JSONB NOT NULL,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "engine" TEXT NOT NULL,
    "inputs" TEXT NOT NULL,
    "frozenBefore" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dayOpen" DOUBLE PRECISION,
    "outHigh" DOUBLE PRECISION,
    "outLow" DOUBLE PRECISION,
    "outClose" DOUBLE PRECISION,
    "moveSd" DOUBLE PRECISION,
    "brier" DOUBLE PRECISION,
    "outcomeAt" TIMESTAMPTZ(3),
    "tradeResult" DOUBLE PRECISION,

    CONSTRAINT "ForecastRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ForecastRecord_userId_kind_instrument_day_asAt_price_key" ON "ForecastRecord"("userId", "kind", "instrument", "day", "asAt", "price");
CREATE INDEX "ForecastRecord_userId_createdAt_idx" ON "ForecastRecord"("userId", "createdAt");
