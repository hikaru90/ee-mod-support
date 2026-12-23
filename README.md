# ee-mod-support

The `support` module of [eigenEnterprise](https://github.com/hikaru90/eigen-enterprise), in its own repo
(plan: the core's `plan/phase-support.md`). A chat on the company's website, answered by AI from an
allowlist of knowledge, handed to the person on duty when a paying customer needs one. It reaches the
core only through the vendored SDK (`vendor/eigen-sdk/`) and ships as a signed bundle. Apache-2.0.

## What is here

The team's side: the Support desk (`/m/support`, laid out like Messages: the in-app assistant and the
website chats in separate sections, filters for kind, state, who, mood and area; take over, reply, hand
back, close; knowledge gaps), settings (`/m/support/settings`: duty, rules, sites — websites with allowed
origins, or the eigenEnterprise-customers channel with its pass issuer — look, knowledge sources), every action as a `support.*` registry tool, the module's tables, the duty and
escalation rules, and the Clef decision kinds.

The visitor side: the widget loader (`client/widget.js`, served at `/pub/support/static/widget.js`)
and the public chat page + endpoints under `/pub/support/…` (`public/`, coreApi 1.2). A site has a
**kind** (plan: the core's `plan/phase-support-channels.md`):

- **`website`** — a company's own website. Put one line on it:

  ```html
  <script src="https://<instance>/pub/support/static/widget.js" data-site="site_…" async></script>
  ```

  The chat opens only inside the site's allowed origins. Every chat is the anonymous `visitor` tier (AI
  only), protected by the origins and the rate limits. No secret, no signed identity.
- **`instances`** — every hosted eigenEnterprise instance as **one** channel ("eigenEnterprise
  customers"). The site stores `passIssuer`, the https origin of the Cloud it trusts
  (`https://cloud.eigenenterprise.app`), and no origins. Each instance's core loads the same widget with
  the pass Cloud gave its box, and the signed-in person — and no site id:

  ```html
  <script src="https://one.eigenenterprise.app/pub/support/static/widget.js"
          data-pass="<pass>" data-name="<name>" data-email="<email>" async></script>
  ```

  In an instance the launcher turns into the chat (sideways into the message line, then up) and back; it and
  the open chat (by its header) can be dragged anywhere, the place is kept in that browser. The chat page has
  its own look there (`APP_CSS`) and follows the app's theme. `data-launcher="menu"` says the page has its own entry for phones: below 768px no
  launcher is drawn and the chat fills the screen. The widget fires `ee-support:available` on `window`
  once the chat can be opened; the page opens it with `window.dispatchEvent(new CustomEvent('ee-support:open'))`.
  On a website nothing of this applies: the launcher stays in the look's corner.

  There is at most one `instances` site (`support.site_create` refuses a second; the stores and the
  partial unique index `site_one_instances` hold it too), so a request with a pass and no `?site=` goes
  to it; with none, the chat answers "This support instance has no customers channel yet; add one in
  Support settings." A request with neither site nor pass is refused (404).

  Setup: (1) on the support instance, Support settings → add a site of kind "eigenEnterprise customers"
  (the issuer is pre-filled with `https://cloud.eigenenterprise.app`); (2) on Cloud, set
  `SUPPORT_INSTANCE_URL` to the support instance's https origin. That is all: Cloud makes and keeps its
  own signing key, nobody copies a key or a site id anywhere.

### The pass (`public/pass.ts`)

`<base64url(payload JSON)>.<base64url(Ed25519 signature over the first part's ASCII bytes)>`, payload
exactly `{ v: 1, kind: "ee-support-pass", kid, company, companyName, box, plan: "pro"|"free", origins, iat, exp }`.
Cloud holds the only private key; the module verifies with the public keys from
`<passIssuer>/api/support/pass-keys` (`{ keys: [{ kid, publicKey: <SPKI DER base64> }] }`), cached an hour,
refetched on an unknown kid at most once a minute; a fetch that fails throws (the chat is refused loudly,
never let in). On an `instances` site every request needs a valid pass (signature with a published kid,
`kind`, `v`, `exp` in the future), else 403 — there is no anonymous chat there. Tier: `pro` → `pro` (AI +
"Talk to a person"), `free` → `user` (AI only). The conversation keeps `company`, `companyName`, `plan`,
`box`, and the person's name/email as the instance stated them (unsigned: the pass proves the company,
not the person). The desk shows company and plan and filters by channel (`siteIds`).

The chat page believes `postMessage` only from its direct parent on an allowed origin: a website's
origins, or the verified pass's `origins`; on an instances site it takes the pass, name and email only
that way and starts only with them.

The answering pipeline (`pipeline/`): one fixed run per visitor message (Clef understands → search
over the allowlisted knowledge → Clef answerable → the LLM writes → Clef answer_safe → escalation rules),
idempotent per step; escalation pushes, pickup timeout, desk answers, cost cap, retention, and the
knowledge index refresh, on the module's tick.

## Integration (2026-12-14)

- `visitor-surface` and `pipeline` merged into `main`; `SupportDeps` carries both the visitor feed and
  desk answers (`fileDeskAnswer`, replacing wiki filing). SDK vendored at coreApi 1.2.0 (`release.json`
  `coreApi ^1.2.0`, `public.static: ["widget.js"]` from `client/widget.js`). Icon `life-buoy`.
- Every Clef kind is `enforced` (no current judge to shadow). `support.message_area` is an offered kind
  (`DecisionKindSpecOffered`): the company's `rules.areas` go with each call. A `pending` / `observed`
  answer is "couldn't decide": the honest reply and a gap (pro chats keep "Talk to a person").
- Shapes checked against ee-mod-website: `website.get_page` → `body`.
- The core's copies (`modules/locked-decision-kinds/support.ts`, `contracts/sdk/official/published/support/shell.ts`)
  must stay byte-equal in substance to `decision-kinds.ts` and `published/shell.ts`.

## Finish (2026-12-14)

- **Cited website links are on the website's own domain.** The knowledge refresh reads `website.site_info`
  (shape checked) and cites each published page by the link it gives. When `site_info` links to the
  console (the site has no domain of its own) the website source fails loud: its passages are dropped,
  the Drive and wiki sources still sync, and the refresh throws naming the cause. Nothing is cited from
  the console.
- **Telling a person** (`pipeline/attend.ts`): a chat that needs one sends a notice (bell and devices) to
  the person on duty, after `pickupMinutes` without an answer to the default person (the owner when none
  is chosen), and after `pickupMinutes` again one email to the default person. On do-not-disturb or
  outside the duty times the email goes out at once. Without any duty times the default person is always
  on duty. It covers escalated chats, a visitor who left their email, and a visitor waiting for whoever
  holds the chat. Recorded per ask in `person_told` (migration 0007); an email that fails is said in the bell.
- **Reply by email** (plan §3.3): `support.reply_by_email` writes to the address the visitor left, in any
  chat that is not closed and that nobody else holds, through the Email module's `email.send_mail`, called
  as the person replying (via module; Email's permission and approval gate apply). Sent first, then stored
  as the person's message and published to the visitor. The sender (`rules.replyFrom`) is picked in the
  settings from the Email module's senders (`support.reply_senders`); `support.rules_set` refuses an
  address that isn't one. The desk shows "Reply by email" on such chats; it only calls the tool.
- **Consent before a contact** (plan §2.4): when the bot asks for an email it notes `emailAskedAt` and the
  chat page shows the email form with a consent line (en + de). An email given there (`/api/email`
  requires `consent: true`), or typed into the chat after the ask, sets `consentAt`. A contact is made
  only with `consentAt` and only when the bot had asked (sales interest, an escalation, or a question it could not answer); an email the
  instance stated alone is no consent.
- **Hello and thanks** are intents of their own (`greeting`, `thanks`): a fixed friendly line, no search, no gap.
- **Abuse** (plan §4.3): one `spam/abuse` answer never locks anyone out; the bot says what the chat is for.
  A customer (pass) is never closed out or refused. The second time in a website chat it closes and
  the visitor's hashed session is stored in `blocked_visitor` for 24 h; every public API endpoint answers it 403 "This chat is not available right
  now." (the chat page shows the same in the visitor's language).
- **Brand defaults:** a site's empty colours are the active Brand visual set's `--primary`,
  `--background`, `--foreground` (as `#RRGGBB`, through `parseColor` from `eigen-sdk/official/brand-theme`),
  resolved per request for the chat page and `/api/look`. The SDK has no reader for the active set, so
  it is read with Brand's own tool `brand.visual_set_list` as the owner. Brand off or no active set →
  the chat's neutral scheme; an active set missing one of the roles fails loud.
- **Resume shows the state:** the session answer carries `personName` (with_person), `emailAsked` and
  `consented`; after a reload the page shows "<name> joined" or "We've asked a person to join." as it does
  live, and the email form with the consent line when the ask is still open.
- **No booking pages** (owner 2026-12-23: they are separate, never part of Support): the rule and the
  link the bot handed out are gone; `support.booking_pages` and `rules_set`'s `bookingPageId` only refuse until
  the core's deprecation window ends; `rules.booking_page_id` is unused and goes with a
  contract migration later. Someone interested in buying is asked for their email.
- **Knowledge folder picker:** settings browses Drive as the admin looking (`support.drive_folders`);
  `support.knowledge_sources_set` refuses a folder the company owner can't open, because the pipeline reads
  it as the owner. Only the folder's own files are read.
- Migration `0003_finish` (add-only): `conversation.email_asked_at`, `conversation.consent_at`,
  `rules.reply_from`, table `blocked_visitor`.

## 0.2.1 (2026-12-18): contract-compatible, every server text in the reader's language

- **0.2.0 kept the core's contract:** `support.site_secret_reveal` and `support.site_secret_rotate` are
  registered again with their old input, and always refuse (`data_not_found`): sites have no secret any
  more; a customer's chat is proven by the Cloud pass (an `instances` site). The conversation outputs
  (`support.close`, `hand_back`, `take_over`, `conversations_list`, `conversation_get`) keep `identity` in
  its old shape (`{ userId, email, name } | null`), always null (no chat has a signed identity); the
  person as their instance states them is the new `visitorIdentity` (`{ email, name } | null`). The core
  declares all three deprecated (core v0.6.6); they go after their window.
- **Server-side language (coreApi ^1.12.0):** tool refusals (the caller's language, `toolLocale`), the
  pages' 401/403/400 and action errors (`readerLocale`), the visitor API's errors (the chat page's `lang`,
  else the reader's), the escalation push and the "AI not ready" notice (each person's own,
  `personLocale`) come from `server-messages.ts`, en + de. `check:i18n` runs in the gate.

## Channels, 0.2.0 (2026-12-17)

- **Removed (announced): the per-site identity-signing secret** — the secret shown on "Add website",
  `support.site_secret_reveal`, `support.site_secret_rotate`, the Reveal / New secret buttons,
  `data-identity`, `signIdentity`/`verifyIdentity`. Nobody had a place to put the secret. A website chat
  is now always `visitor`; paying eigenEnterprise customers are recognised by the Cloud pass instead.
  Migration `0004_channels` (add-only) drops NOT NULL on `site.secret_sealed` / `secret_rotated_at` and
  sets both NULL on every row (the stored secrets are erased); the columns go one release later in an
  `-- ee:contract` file. It also adds `site.kind` (default `website`), `site.pass_issuer` (set exactly for
  `instances`), and `conversation.company`, `company_name`, `plan`, `box`. `identity` keeps
  `{ name, email }` (no `userId` any more).
- **Framing an instances chat — decision:** the plan said `frame-ancestors https:` (the pass is the gate).
  The SDK host takes exact origins only (`checkOrigins`: `scheme://host[:port]`, an empty list refuses),
  so `https:` can't be expressed. Instead the widget puts the pass in the chat frame's and `/api/look`'s
  query (`?pass=`; a signed statement, not a secret; the page sends `no-referrer`), the module's
  `allowedOrigins` verifies it and answers with the pass's `origins`: `frame-ancestors` and CORS are
  exactly the instance's own addresses — tighter than `https:`. The chat page itself still takes the pass
  it uses only by `postMessage` from such a parent, and every API call carries that pass again.
- **Outbound HTTP:** an official module runs in the core's process, so the key fetch is Node's own
  `fetch` (as search-console reaches Google), with a 10 s timeout. No manifest declaration exists or is
  needed for official modules (`permissions.network` is the company-module `module.yaml` egress proxy).
- Not yet: the AI readiness check (comes with a core SDK change).

## Layout

| Path | What |
|---|---|
| `release.json` | `id`, `version`, `coreApi`, `mounts` |
| `official.ts`, `manifest.ts`, `live.ts` | the module definition, its manifest, its wiring to the SDK context |
| `tools.ts` | the `support.*` registry tools (pages, CLI, MCP and the agent all use these) |
| `duty.ts` | who is on duty (weekly slots, overrides, default person, explicit time zones) |
| `escalation.ts` | escalate or not: plain rules over Clef's answers (free tiers never) |
| `decision-kinds.ts` | the Clef kinds (`support.message_intent`, `.message_area`, `.mood`, `.urgency`, `.answerable`, `.answer_safe`, `.needs_person`) as plain specs |
| `db-store.ts`, `memory-store.ts`, `store-contract.ts` | storage over `mod_support` and in memory, one contract spec for both |
| `pipeline/` | the answering pipeline: `run.ts` (one message), `knowledge.ts` (allowlist index + search), `escalate.ts`, `chores.ts` (tick), `text.ts` (prompt, guardrails, visitor notices en+de), `store.ts`, `live.ts` (SDK wiring) |
| `migrations/` | the module's own schema |
| `routes/`, `page-server.ts`, `messages.ts` | the pages (clients of the tools) and their copy (en, de) |
| `public/`, `client/widget.js`, `feed.ts` | the visitor surface (chat page, endpoints, the Cloud pass check, visitor token), the loader, live updates |
| `published/shell.ts` | route, icon, blurb and events for the core's shell |
| `vendor/eigen-sdk/` | the SDK, copied from the core (`.sdk-commit`) |

## Run the gate

```sh
npm ci
npx playwright install chromium
npm run gate        # check:imports + check:types + test; *.pg.spec.ts need DATABASE_URL
```

## AI readiness (2026-12-17, plan/phase-support-channels.md §9)

- SDK re-vendored from the core's `support-channels` worktree (c2bd7b3f), `release.json` `coreApi ^1.11.0`:
  `aiReadinessOf(ctx).check(['decision', 'chat', 'embedding'])` (`SUPPORT_AI_SLOTS`), no model call.
- `support.ai_readiness` (read, members) answers `{ ready, problems: [{ slot, message }] }`.
- **Switching Support on cannot be vetoed by the module**: the SDK has no activation hook (only `start`,
  `stop` and `lifecycle.memberRemoved`). So `support.site_create` refuses (`not_configured`, every
  problem and "Settings → AI") while not ready: without a site there is no widget line and no chat.
- Settings shows the readiness at the top (each problem, a link to Settings → AI) and hides each
  website's line while not ready.
- When a visitor message fails because the AI is not ready (the gateway's `LlmNotConfiguredError`, or the
  readiness check after the failure names a problem): the message is marked failed (`message.failed_at`,
  `failure`, migration 0005; shown in the desk), the visitor reads the fixed "The chat is unavailable
  right now" (en/de, never model-written), every admin gets a bell notice (`notificationsOf(ctx)`, key
  `ai-unavailable:<day>`, opens Support settings), and the message leaves the re-run queue. No other model
  answers. Any other failure throws and is re-run as before.
