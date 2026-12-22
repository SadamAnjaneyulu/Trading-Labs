-- CreateTable
CREATE TABLE "BrokerConnection" (
    "userId" TEXT NOT NULL,
    "broker" TEXT NOT NULL,
    "keys" TEXT NOT NULL,
    "session" TEXT,
    "sessionEnds" TIMESTAMPTZ(3),
    "masked" TEXT NOT NULL,
    "account" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BrokerConnection_pkey" PRIMARY KEY ("userId","broker")
);

-- AddForeignKey
ALTER TABLE "BrokerConnection" ADD CONSTRAINT "BrokerConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
