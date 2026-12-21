-- CreateTable
CREATE TABLE "PaperBook" (
    "id" TEXT NOT NULL,
    "strategyId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "state" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaperBook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaperEvent" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaperEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaperBook_strategyId_provider_symbol_key" ON "PaperBook"("strategyId", "provider", "symbol");

-- CreateIndex
CREATE UNIQUE INDEX "PaperEvent_bookId_version_key" ON "PaperEvent"("bookId", "version");

-- AddForeignKey
ALTER TABLE "PaperBook" ADD CONSTRAINT "PaperBook_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "Strategy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaperEvent" ADD CONSTRAINT "PaperEvent_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "PaperBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
