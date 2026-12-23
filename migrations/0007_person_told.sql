-- Who was told that a chat needs a person, and how (pipeline/attend.ts): one row per chat, ask and step,
-- so nobody is told twice. `ask` names what set it off (an escalation, a left email, a message in a held
-- chat). Replaces escalation_notice, which stays (expand/contract). Adds only (expand).
CREATE TABLE "person_told" (
	"conversation_id" uuid NOT NULL REFERENCES "conversation" ("id") ON DELETE CASCADE,
	"ask" text NOT NULL,
	"step" text NOT NULL,
	"person_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("conversation_id", "ask", "step")
);
