-- Support module: its tables (plan/phase-support.md §6). Runs as the module role with
-- search_path = mod_support (the core's module migration runner), so names are unqualified and
-- nothing here can reach a core table; links to core data (people, booking pages, Drive folders,
-- wiki pages, decision-log rows) are plain ids. Add-only: a later change is a new file.

-- A website the widget runs on: who may embed it, how it looks, the sealed identity-signing secret.
CREATE TABLE "site" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"allowed_origins" text[] NOT NULL DEFAULT '{}',
	"style" jsonb NOT NULL,
	-- HMAC key for signed identity claims (plan §3.1), sealed by the host (ctx.secrets); never plain.
	"secret_sealed" text NOT NULL,
	"secret_rotated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "conversation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"site_id" text NOT NULL REFERENCES "site" ("id"),
	"visitor_session" text NOT NULL,
	"tier" text NOT NULL CHECK ("tier" IN ('visitor', 'user', 'pro')),
	-- The signed identity claim's content ({ userId, email, name }) for user/pro; NULL for visitor.
	"identity" jsonb,
	"email" text,
	"state" text NOT NULL CHECK ("state" IN ('open', 'waiting', 'with_person', 'closed')),
	-- The member holding it (a core person id); set exactly while state = with_person.
	"holder_id" text,
	"area" text,
	"mood" text CHECK ("mood" IN ('calm', 'unsure', 'annoyed', 'angry')),
	"language" text,
	"started_at" timestamp with time zone NOT NULL,
	"last_message_at" timestamp with time zone NOT NULL,
	"escalated_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	CHECK (("state" = 'with_person') = ("holder_id" IS NOT NULL)),
	CHECK (("state" = 'closed') = ("closed_at" IS NOT NULL)),
	CHECK (("tier" = 'visitor') = ("identity" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "conversation_state_last" ON "conversation" ("state", "last_message_at" DESC);
--> statement-breakpoint
CREATE INDEX "conversation_session" ON "conversation" ("site_id", "visitor_session");
--> statement-breakpoint
CREATE TABLE "message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	-- Insertion order: two messages of one pipeline run share `at` (the booking link, then the email ask).
	"seq" bigint GENERATED ALWAYS AS IDENTITY,
	"conversation_id" uuid NOT NULL REFERENCES "conversation" ("id") ON DELETE CASCADE,
	"author" text NOT NULL CHECK ("author" IN ('visitor', 'bot', 'person')),
	"person_id" text,
	"text" text NOT NULL,
	-- [{ kind, ref, title, url }]: what an AI answer rests on.
	"sources" jsonb NOT NULL DEFAULT '[]',
	-- The kernel decision-log ids of Jev's answers about this message (the log holds the answers).
	"decision_ids" text[] NOT NULL DEFAULT '{}',
	-- Jev's answers by kind id, for the desk's view.
	"answers" jsonb NOT NULL DEFAULT '{}',
	"at" timestamp with time zone NOT NULL,
	CHECK (("author" = 'person') = ("person_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "message_conversation_at" ON "message" ("conversation_id", "at");
--> statement-breakpoint
-- Questions the AI could not answer, for the team to answer into the knowledge.
CREATE TABLE "gap" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"conversation_id" uuid NOT NULL REFERENCES "conversation" ("id") ON DELETE CASCADE,
	"message_id" uuid NOT NULL REFERENCES "message" ("id") ON DELETE CASCADE,
	"question" text NOT NULL,
	"area" text,
	"found_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by" text,
	CHECK (("answered_at" IS NULL) = ("answered_by" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "gap_open" ON "gap" ("found_at" DESC) WHERE "answered_at" IS NULL;
--> statement-breakpoint
-- Weekly duty slots: person on duty on an ISO weekday from start until end (wall clock, own zone).
CREATE TABLE "duty_slot" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"person_id" text NOT NULL,
	"weekday" smallint NOT NULL CHECK ("weekday" BETWEEN 1 AND 7),
	"start_time" text NOT NULL CHECK ("start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	"end_time" text NOT NULL CHECK ("end_time" ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'),
	"time_zone" text NOT NULL,
	CHECK ("start_time" < "end_time")
);
--> statement-breakpoint
-- "I'm covering": all day from `from_day` through `to_day` in its zone.
CREATE TABLE "duty_override" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"person_id" text NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"time_zone" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CHECK ("from_day" <= "to_day")
);
--> statement-breakpoint
-- The company's settings: one row (id = true). Absent until first saved; the module's defaults stand.
CREATE TABLE "rules" (
	"id" boolean PRIMARY KEY DEFAULT true CHECK ("id"),
	-- The default person (plan §3.4); NULL until set.
	"default_person_id" text,
	"areas" text[] NOT NULL,
	"cost_cap_cents" integer NOT NULL CHECK ("cost_cap_cents" >= 0),
	"retention_months" integer NOT NULL CHECK ("retention_months" >= 1),
	"booking_page_id" text,
	"docs_url" text,
	"pickup_minutes" integer NOT NULL CHECK ("pickup_minutes" >= 1)
);
--> statement-breakpoint
-- The knowledge allowlist (plan §4.1): one row (id = true).
CREATE TABLE "knowledge_source" (
	"id" boolean PRIMARY KEY DEFAULT true CHECK ("id"),
	"website_pages" boolean NOT NULL,
	"drive_folder_id" text,
	"wiki_pages" text[] NOT NULL
);
