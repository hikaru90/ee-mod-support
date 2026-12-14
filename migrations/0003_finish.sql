-- Support finish (plan/phase-support.md §2.4, §3.3, §4.3): consent before a contact, the reply-by-email
-- sender, and visitors refused after spam/abuse. Adds only (expand).
ALTER TABLE "conversation" ADD COLUMN "email_asked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "consent_at" timestamp with time zone;
--> statement-breakpoint
-- The Email module sender a person's email reply goes out from (email.sender_list), null for none.
ALTER TABLE "rules" ADD COLUMN "reply_from" text;
--> statement-breakpoint
-- A visitor (the SHA-256 of their token, never the token) refused on the public endpoints until `until`.
CREATE TABLE "blocked_visitor" (
	"visitor_session" text PRIMARY KEY,
	"until" timestamp with time zone NOT NULL
);
