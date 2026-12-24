-- One row per model call of the in app agent: what answered, how long it took and what it used.
CREATE TABLE "AgentCall" (
    "id" SERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'pending',
    "ms" INTEGER,
    "tokensIn" INTEGER NOT NULL DEFAULT 0,
    "tokensOut" INTEGER NOT NULL DEFAULT 0,
    "estimated" BOOLEAN NOT NULL DEFAULT false,
    "testCase" TEXT,
    "passed" BOOLEAN,

    CONSTRAINT "AgentCall_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentCall_provider_at_idx" ON "AgentCall"("provider", "at");
