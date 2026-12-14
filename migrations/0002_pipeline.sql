-- Support module: the answering pipeline's tables (plan/phase-support.md §2, §3.2–3.4, §4.1).
-- Add-only. Runs as the module role with search_path = mod_support. The module role has no usage on
-- the company schema (core migration 0256), so pgvector's type is out of reach: embeddings are plain
-- float8[] and the nearest chunks are ranked in the module (a company's support knowledge is small).

-- The searchable support knowledge: chunks of the allowlisted sources (website pages, the one Drive
-- folder, wiki pages marked for customers) and the desk answers. Nothing else is ever indexed.
CREATE TABLE "knowledge_chunk" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" text NOT NULL CHECK ("kind" IN ('website', 'drive', 'wiki', 'desk')),
	-- The source's own id (page slug, Drive file id, wiki slug, desk answer id).
	"ref" text NOT NULL,
	"seq" integer NOT NULL CHECK ("seq" >= 0),
	"title" text NOT NULL,
	"url" text,
	"text" text NOT NULL,
	-- sha256 of the source's whole text when indexed: an unchanged source is not embedded again.
	"source_hash" text NOT NULL,
	"embedding" float8[] NOT NULL CHECK (cardinality("embedding") > 0),
	"indexed_at" timestamp with time zone NOT NULL,
	UNIQUE ("kind", "ref", "seq")
);
--> statement-breakpoint
-- Answers a person filed from the desk (support.file_answer): the module's own knowledge, not the wiki.
CREATE TABLE "desk_answer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"filed_by" text NOT NULL,
	"gap_id" uuid REFERENCES "gap" ("id") ON DELETE SET NULL,
	"filed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
-- One row per (visitor message, step) once the step finished: its result. A re-run after a crash
-- reads these instead of asking or sending again (idempotent per message, plan §3.2).
CREATE TABLE "pipeline_step" (
	"message_id" uuid NOT NULL REFERENCES "message" ("id") ON DELETE CASCADE,
	"step" text NOT NULL,
	"result" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("message_id", "step")
);
--> statement-breakpoint
-- A visitor message the pipeline has not finished (the endpoint's call crashed or never ran): the tick re-runs it.
CREATE TABLE "pipeline_pending" (
	"message_id" uuid PRIMARY KEY REFERENCES "message" ("id") ON DELETE CASCADE,
	"conversation_id" uuid NOT NULL REFERENCES "conversation" ("id") ON DELETE CASCADE,
	"talk_to_person" boolean NOT NULL,
	"queued_at" timestamp with time zone NOT NULL,
	"attempts" integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
-- The AI cost a conversation has run up (provider-reported USD of the writing calls), for the cap.
CREATE TABLE "conversation_cost" (
	"conversation_id" uuid PRIMARY KEY REFERENCES "conversation" ("id") ON DELETE CASCADE,
	"usd" numeric NOT NULL DEFAULT 0 CHECK ("usd" >= 0)
);
--> statement-breakpoint
-- Who was pushed about an escalation (on duty first, then the default person after the pickup time).
CREATE TABLE "escalation_notice" (
	"conversation_id" uuid NOT NULL REFERENCES "conversation" ("id") ON DELETE CASCADE,
	"escalated_at" timestamp with time zone NOT NULL,
	"target" text NOT NULL CHECK ("target" IN ('on_duty', 'default', 'email')),
	"person_id" text,
	"at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("conversation_id", "escalated_at", "target")
);
--> statement-breakpoint
-- When each periodic chore last ran (retention daily, knowledge refresh hourly).
CREATE TABLE "chore_run" (
	"name" text PRIMARY KEY,
	"at" timestamp with time zone NOT NULL
);
