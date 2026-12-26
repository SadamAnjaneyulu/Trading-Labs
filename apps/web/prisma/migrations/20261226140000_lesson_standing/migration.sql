-- A lesson the user made a standing rule: sent with every request, not only similar ones.
ALTER TABLE "Lesson" ADD COLUMN "always" BOOLEAN NOT NULL DEFAULT false;
