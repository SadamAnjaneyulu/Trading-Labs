-- The user's own corrections about how the agent should read a request.
CREATE TABLE "Lesson" (
    "id" SERIAL NOT NULL,
    "userId" TEXT NOT NULL,
    "asked" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Lesson_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Lesson_userId_idx" ON "Lesson"("userId");
