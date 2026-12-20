-- AlterTable
ALTER TABLE "Instrument" ADD COLUMN     "costPerContract" DOUBLE PRECISION,
ADD COLUMN     "slippagePoints" DOUBLE PRECISION,
ADD COLUMN     "contracts" DOUBLE PRECISION,
ADD COLUMN     "capital" DOUBLE PRECISION,
ADD COLUMN     "intrabar" TEXT,
ADD COLUMN     "costSource" TEXT NOT NULL DEFAULT '';
