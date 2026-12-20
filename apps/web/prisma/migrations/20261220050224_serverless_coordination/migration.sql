-- CreateTable
CREATE TABLE "EngineSlot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EngineSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestLock" (
    "key" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IngestLock_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "EngineSlot_userId_createdAt_idx" ON "EngineSlot"("userId", "createdAt");
