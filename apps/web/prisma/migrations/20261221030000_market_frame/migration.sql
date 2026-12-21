CREATE TABLE "MarketFrame" (
    "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "clock" TEXT NOT NULL,
    "rows" JSONB NOT NULL,
    PRIMARY KEY ("userId", "kind", "provider", "symbol")
);
