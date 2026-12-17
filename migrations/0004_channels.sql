-- Support channels (plan/phase-support-channels.md §1, §4). Adds only (expand); the secret columns are
-- dropped one release later in an `-- ee:contract` file.
-- 1. The per-site identity-signing secret is gone: its columns lose NOT NULL and every stored secret
--    is erased. The code no longer reads or writes them.
ALTER TABLE "site" ALTER COLUMN "secret_sealed" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "site" ALTER COLUMN "secret_rotated_at" DROP NOT NULL;
--> statement-breakpoint
UPDATE "site" SET "secret_sealed" = NULL, "secret_rotated_at" = NULL;
--> statement-breakpoint
-- 2. A site's kind: website (allowed origins, anonymous visitors) or instances (passes signed by the
--    Cloud at pass_issuer, an https origin; no origin list).
ALTER TABLE "site" ADD COLUMN "kind" text NOT NULL DEFAULT 'website' CHECK ("kind" IN ('website', 'instances'));
--> statement-breakpoint
ALTER TABLE "site" ADD COLUMN "pass_issuer" text;
--> statement-breakpoint
ALTER TABLE "site" ADD CONSTRAINT "site_pass_issuer_by_kind" CHECK (("kind" = 'instances') = ("pass_issuer" IS NOT NULL));
--> statement-breakpoint
-- 3. What a verified pass says about a conversation on an instances site; NULL on a website.
ALTER TABLE "conversation" ADD COLUMN "company" text;
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "company_name" text;
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "plan" text CHECK ("plan" IN ('pro', 'free'));
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "box" text;
--> statement-breakpoint
CREATE INDEX "conversation_site_idx" ON "conversation" ("site_id", "last_message_at" DESC);
