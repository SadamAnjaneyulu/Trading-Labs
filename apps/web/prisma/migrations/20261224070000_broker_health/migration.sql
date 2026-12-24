-- AlterTable
ALTER TABLE "BrokerConnection" ADD COLUMN     "checkedAt" TIMESTAMPTZ(3),
ADD COLUMN     "problem" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "triedAt" TIMESTAMPTZ(3);
