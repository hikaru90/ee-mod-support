# ee-mod-support

The `support` module of [eigenEnterprise](https://github.com/hikaru90/eigen-enterprise), in its own repo
(plan: the core's `plan/phase-support.md`). A chat on the company's website, answered by AI from an
allowlist of knowledge, handed to the person on duty when a paying customer needs one. It reaches the
core only through the vendored SDK (`vendor/eigen-sdk/`) and ships as a signed bundle. Apache-2.0.

## What is here

The team's side: the Support desk (`/m/support`: chats, take over, reply, hand back, close, knowledge
gaps), settings (`/m/support/settings`: duty, rules, websites with allowed origins and secret, look,
knowledge sources), every action as a `support.*` registry tool, the module's tables, the duty and
escalation rules, and the Jev decision kinds.

Not yet: the visitor side (widget, public endpoints, the answering pipeline, escalation pushes,
retention). It needs the core's public visitor surface (plan §7).

## Layout

| Path | What |
|---|---|
| `release.json` | `id`, `version`, `coreApi`, `mounts` |
| `official.ts`, `manifest.ts`, `live.ts` | the module definition, its manifest, its wiring to the SDK context |
| `tools.ts` | the `support.*` registry tools (pages, CLI, MCP and the agent all use these) |
| `duty.ts` | who is on duty (weekly slots, overrides, default person, explicit time zones), whom to notify |
| `escalation.ts` | escalate or not: plain rules over Jev's answers (free tiers never) |
| `decision-kinds.ts` | the Jev kinds (`support.message_intent`, `.message_area`, `.mood`, `.urgency`, `.answerable`, `.answer_safe`, `.needs_person`) as plain specs |
| `db-store.ts`, `memory-store.ts`, `store-contract.ts` | storage over `mod_support` and in memory, one contract spec for both |
| `migrations/` | the module's own schema |
| `routes/`, `page-server.ts`, `messages.ts` | the pages (clients of the tools) and their copy (en, de) |
| `published/shell.ts` | route, icon, blurb and events for the core's shell |
| `vendor/eigen-sdk/` | the SDK, copied from the core (`.sdk-commit`) |

## Run the gate

```sh
npm ci
npx playwright install chromium
npm run gate        # check:imports + check:types + test; *.pg.spec.ts need DATABASE_URL
```
