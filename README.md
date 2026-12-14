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

The visitor side: the widget loader (`client/widget.js`, served at `/pub/support/static/widget.js`)
and the public chat page + endpoints under `/pub/support/…` (`public/`, coreApi 1.2). On a site:

```html
<script src="https://<instance>/pub/support/static/widget.js" data-site="site_…" data-identity="<signed token, optional>" async></script>
```

`data-identity` is `<base64url(JSON {userId, email, name, tier: "user"|"pro", exp})>.<base64url(HMAC-SHA256(site secret, first part))>`
(`public/identity.ts` `signIdentity`); anything that doesn't verify is the anonymous `visitor` tier.

The answering pipeline (`pipeline/`): one fixed run per visitor message (Jev understands → search
over the allowlisted knowledge → Jev answerable → the LLM writes → Jev answer_safe → escalation rules),
idempotent per step; escalation pushes, pickup timeout, desk answers, cost cap, retention, and the
knowledge index refresh, on the module's tick.

## Integration (2026-12-14)

- `visitor-surface` and `pipeline` merged into `main`; `SupportDeps` carries both the visitor feed and
  desk answers (`fileDeskAnswer`, replacing wiki filing). SDK vendored at coreApi 1.2.0 (`release.json`
  `coreApi ^1.2.0`, `public.static: ["widget.js"]` from `client/widget.js`). Icon `life-buoy`.
- Every Jev kind is `enforced` (no current judge to shadow). `support.message_area` is an offered kind
  (`DecisionKindSpecOffered`): the company's `rules.areas` go with each call. A `pending` / `observed`
  answer is "couldn't decide": the honest reply and a gap (pro chats keep "Talk to a person").
- Shapes checked against ee-mod-website / ee-mod-calendar: `website.get_page` → `body`;
  `calendar.booking_pages` → `path` and `active` (not `enabled`). The booking page in the rules must be
  the company owner's (the pipeline calls Calendar as the owner).
- The core's copies (`modules/locked-decision-kinds/support.ts`, `contracts/sdk/official/published/support/shell.ts`)
  must stay byte-equal in substance to `decision-kinds.ts` and `published/shell.ts`.

## Finish (2026-12-14)

- **Cited website links are on the website's own domain.** The knowledge refresh reads `website.site_info`
  (shape checked) and cites each published page by the link it gives. When `site_info` links to the
  console (the site has no domain of its own) the website source fails loud: its passages are dropped,
  the Drive and wiki sources still sync, and the refresh throws naming the cause. Nothing is cited from
  the console.
- **Reply by email** (plan §3.3): `support.reply_by_email` answers a chat in `waiting` that has a
  visitor email, through the Email module's `email.send_mail`, called as the person replying (via module;
  Email's permission and approval gate apply). Sent first, then stored as the person's message and
  published to the chat, so a visitor who comes back sees it. The sender is `rules.replyFrom`, picked in
  settings from the Email module's senders (`support.reply_senders`); `support.rules_set` refuses an
  address that isn't one. The desk shows "Reply by email" on such chats; it only calls the tool.
- **Consent before a contact** (plan §2.4): when the bot asks for an email it notes `emailAskedAt` and the
  chat page shows the email form with a consent line (en + de). An email given there (`/api/email`
  requires `consent: true`), or typed into the chat after the ask, sets `consentAt`. A contact is made
  only with `consentAt` and only when the bot had asked (sales interest or an escalation); a signed
  identity's email alone is no consent.
- **Abuse** (plan §4.3): after a `spam/abuse` answer the visitor's hashed session is stored in
  `blocked_visitor` for 24 h; every public API endpoint answers it 403 "This chat is not available right
  now." (the chat page shows the same in the visitor's language).
- **Brand defaults:** a site's empty colours are the active Brand visual set's `--primary`,
  `--background`, `--foreground` (as `#RRGGBB`, through `parseColor` from `eigen-sdk/official/brand-theme`),
  resolved per request for the chat page and `/api/look`. The SDK has no reader for the active set, so
  it is read with Brand's own tool `brand.visual_set_list` as the owner. Brand off or no active set →
  the chat's neutral scheme; an active set missing one of the roles fails loud.
- **Resume shows the state:** the session answer carries `personName` (with_person), `emailAsked` and
  `consented`; after a reload the page shows "<name> joined" or "We've asked a person to join." as it does
  live, and the email form with the consent line when the ask is still open.
- **Booking page picker:** settings lists exactly the company owner's booking pages
  (`support.booking_pages`, Calendar as the owner) and says why; `support.rules_set` refuses any other or
  a switched-off one.
- Migration `0003_finish` (add-only): `conversation.email_asked_at`, `conversation.consent_at`,
  `rules.reply_from`, table `blocked_visitor`.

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
| `pipeline/` | the answering pipeline: `run.ts` (one message), `knowledge.ts` (allowlist index + search), `escalate.ts`, `chores.ts` (tick), `text.ts` (prompt, guardrails, visitor notices en+de), `store.ts`, `live.ts` (SDK wiring) |
| `migrations/` | the module's own schema |
| `routes/`, `page-server.ts`, `messages.ts` | the pages (clients of the tools) and their copy (en, de) |
| `public/`, `client/widget.js`, `feed.ts` | the visitor surface (chat page, endpoints, signed identity, visitor token), the loader, live updates |
| `published/shell.ts` | route, icon, blurb and events for the core's shell |
| `vendor/eigen-sdk/` | the SDK, copied from the core (`.sdk-commit`) |

## Run the gate

```sh
npm ci
npx playwright install chromium
npm run gate        # check:imports + check:types + test; *.pg.spec.ts need DATABASE_URL
```
