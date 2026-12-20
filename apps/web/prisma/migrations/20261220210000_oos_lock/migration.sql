-- CreateTable
CREATE TABLE "OosLock" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "oosStart" DATE NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "history" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OosLock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OosLock_userId_series_key" ON "OosLock"("userId", "series");

-- AddForeignKey
ALTER TABLE "OosLock" ADD CONSTRAINT "OosLock_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
