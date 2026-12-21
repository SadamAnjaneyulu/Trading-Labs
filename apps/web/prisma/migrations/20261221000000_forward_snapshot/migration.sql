CREATE TABLE "ForwardSnapshot" (
    "strategyId" TEXT NOT NULL PRIMARY KEY REFERENCES "Strategy"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "source" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "tradesCsv" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
