-- AI readiness (plan/phase-support-channels.md §9). Adds only (expand).
-- A visitor message the pipeline could not answer because the company's AI is not ready (a slot does
-- not resolve): when, and the core's sentences why. The desk shows it as failed.
ALTER TABLE "message" ADD COLUMN "failed_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "failure" text;
--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_failure_together" CHECK (("failed_at" IS NULL) = ("failure" IS NULL));
