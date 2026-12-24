-- Connector programs on the user's own computer: what the site shows and the Run and Stop presses.
CREATE TABLE "PlatformRunner" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "instrument" TEXT NOT NULL,
    "strategy" JSONB,
    "label" TEXT NOT NULL DEFAULT '',
    "running" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "stops" INTEGER NOT NULL DEFAULT 0,
    "status" JSONB NOT NULL DEFAULT '{}',
    "seenAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformRunner_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlatformRunner_userId_name_key" ON "PlatformRunner"("userId", "name");
ALTER TABLE "PlatformRunner" ADD CONSTRAINT "PlatformRunner_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
