import { z } from 'zod'
import { toolLocale, toolRefusal, type AiReadiness, type Locale, type ModuleMember, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { InputProblem, serverMessages, type ServerMessageKey, type ServerParams } from './server-messages'
import { assertOverride, assertSlot, whoIsOnDuty } from './duty'
import { reachesPerson } from './escalation'
import type { Feed } from './feed'
import { escapeHtml } from './public/chat-page'
import { issuerOf } from './public/pass'
import { primaryLanguage } from './pipeline/text'
import {
  CONVERSATION_STATES,
  DEFAULT_STYLE,
  LAUNCHER_ICONS,
  LAUNCHER_POSITIONS,
  MOODS,
  PASS_PLANS,
  SITE_KINDS,
  SUPPORT_MODULE_ID,
  TIERS,
  type Conversation,
  type Gap,
  type Message,
  type Site,
  type SupportEvent,
  type SupportStore,
} from './types'

/**
 * Support's registry tools (plan §5): the desk page, settings page, CLI, MCP and the agent reach the
 * same. Everything a person on the team does is here; the visitor side (widget, answering) is not.
 *
 * Who may do what:
 *  - every member reads the desk and works conversations (take over, reply, hand back, close, file);
 *  - only a person takes a conversation over and replies in it (the visitor sees a person join);
 *  - a member sets their own duty override ("I'm covering"); admins set anyone's, and the weekly duty,
 *    rules, sites, style and knowledge sources.
 * No site holds a secret (plan/phase-support-channels.md §1): a website chat is anonymous, an
 * instances chat is proven by Cloud's signed pass (public/pass.ts).
 */

export type DriveFolderRef = { id: string; name: string }
export type DriveFolders = { folder: (DriveFolderRef & { files: number }) | null; path: DriveFolderRef[]; folders: DriveFolderRef[] }

export type SupportDeps = {
  now: () => Date
  store: SupportStore
  emit: (type: SupportEvent, payload: Record<string, unknown>) => Promise<void>
  /** A new public site id. */
  newSiteId: () => string
  /** The company's people (names for the desk; duty must name members). */
  members: () => Promise<ModuleMember[]>
  /** Live updates to the visitor's chat (feed.ts): a person's reply, joined, left, closed. */
  feed: Feed
  /** Saves a person's answer into the module's desk answers (embedded, searched by the pipeline, plan §3.3). */
  fileDeskAnswer: (ctx: ToolContext, input: { question: string; answer: string; gapId: string | null }) => Promise<{ id: string }>
  /** The company owner's Calendar booking pages (the pipeline hands the rules' page out as the owner). */
  bookingPages: () => Promise<Array<{ id: string; title: string; active: boolean; url: string }>>
  /** One level of Drive's folders (null = the top, with the folders shared with them), as the person asking. */
  driveFolders: (ctx: ToolContext, folderId: string | null) => Promise<DriveFolders>
  /** Whether the company owner can open a Drive folder: the pipeline reads the knowledge folder as the owner. */
  ownerOpensFolder: (folderId: string) => Promise<boolean>
  /** The Email module's senders (email.sender_list), as the person asking. */
  senders: (ctx: ToolContext) => Promise<Array<{ address: string; displayName: string | null; isDefault: boolean }>>
  /** One email through the Email module (email.send_mail), as the person replying. */
  sendMail: (ctx: ToolContext, mail: { to: string; from: string; replyTo: string; subject: string; text: string; html: string }) => Promise<void>
  /** Whether the company's AI slots Support needs (SUPPORT_AI_SLOTS) resolve now; no model call. */
  aiReadiness: () => Promise<AiReadiness>
  /** The allowlist changed: refresh the knowledge index with the next tick. */
  knowledgeChanged: () => Promise<void>
  /** This instance's public https origin (the widget line names it). */
  installOrigin: () => Promise<string>
}

/** The sentence a refusal or a page shows for an AI that is not ready: every problem, then where to fix it. */
export function notReadyText(r: AiReadiness, locale: Locale): string {
  return serverMessages.t('srv_not_ready', locale, { problems: r.problems.map((p) => `${p.slot}: ${p.message}`).join(' ') })
}

type RefusalCode = Parameters<typeof toolRefusal>[0]

/** A refusal in the caller's language (toolLocale: a person's own, else the company's). */
async function refusal(ctx: ToolContext, code: RefusalCode, key: ServerMessageKey, params: ServerParams = {}, details?: Record<string, unknown>): Promise<Error> {
  return toolRefusal(code, serverMessages.t(key, await toolLocale(ctx), params), details)
}

/** A person's email reply to a visitor (plan §3.3), in the visitor's language (en, de). */
const EMAIL_REPLY = {
  en: { subject: (bot: string) => `Your chat with ${bot}`, footer: 'You can answer this email; it reaches our support team. If you open the chat on our website again, you will find this reply there too.' },
  de: { subject: (bot: string) => `Dein Chat mit ${bot}`, footer: 'Du kannst auf diese E-Mail antworten; sie erreicht unser Support-Team. Wenn du den Chat auf unserer Website wieder öffnest, findest du diese Antwort auch dort.' },
} as const

export function emailReply(language: string | null, botName: string, text: string): { subject: string; text: string; html: string } {
  const l = EMAIL_REPLY[primaryLanguage(language) === 'de' ? 'de' : 'en']
  const para = (t: string) => `<p>${escapeHtml(t).replace(/\n/g, '<br>')}</p>`
  return { subject: l.subject(botName), text: `${text}\n\n--\n${l.footer}`, html: `${para(text)}<hr>${para(l.footer)}` }
}

const MEMBERS = { roles: ['admin', 'member'] }
const ADMIN = { roles: ['admin'] }

const none = z.object({}).strict()
const id = z.string().min(1).max(200)

/** The person a desk action is for: only a person takes over and replies. */
async function personOf(ctx: ToolContext, why: ServerMessageKey): Promise<string> {
  if (ctx.principal.kind !== 'human') throw await refusal(ctx, 'permission_denied', why)
  return ctx.principal.id
}

const isAdmin = (ctx: ToolContext) => ctx.principal.roles.includes('admin')

async function conversationOf(ctx: ToolContext, d: SupportDeps, conversationId: string): Promise<Conversation> {
  const c = await d.store.conversation(conversationId)
  if (!c) throw await refusal(ctx, 'data_not_found', 'srv_no_conversation', { id: conversationId })
  return c
}

async function siteOf(ctx: ToolContext, d: SupportDeps, siteId: string): Promise<Site> {
  const s = await d.store.site(siteId)
  if (!s) throw await refusal(ctx, 'data_not_found', 'srv_no_site', { id: siteId })
  return s
}

async function assertMembers(ctx: ToolContext, d: SupportDeps, ids: Iterable<string>): Promise<void> {
  const known = new Set((await d.members()).map((m) => m.id))
  const unknown = [...new Set(ids)].filter((x) => !known.has(x))
  if (unknown.length) throw await refusal(ctx, 'invalid_input', 'srv_not_members', { ids: unknown.join(', ') })
}

async function namesOf(d: SupportDeps, ids: Iterable<string | null>): Promise<Record<string, string>> {
  const wanted = new Set([...ids].filter((x): x is string => x !== null))
  if (!wanted.size) return {}
  return Object.fromEntries((await d.members()).filter((m) => wanted.has(m.id)).map((m) => [m.id, m.name]))
}

/** Domain validation as a refusal the caller can act on (the message says what is wrong). */
async function asInput<T>(ctx: ToolContext, run: () => T): Promise<T> {
  try {
    return run()
  } catch (err) {
    if (err instanceof InputProblem) throw toolRefusal('invalid_input', err.in(await toolLocale(ctx)))
    throw err
  }
}

// ── Wire shapes ────────────────────────────────────────────────────────────────────────────────

const iso = (d: Date | null) => (d ? d.toISOString() : null)

const conversationWire = (c: Conversation) => ({
  id: c.id,
  siteId: c.siteId,
  tier: c.tier,
  /** Deprecated: the old signed identity (a userId the company's app signed). No chat has one any more: always null. */
  identity: null,
  /** The person as their instance states it (unsigned; customers channel only), else null. */
  visitorIdentity: c.identity,
  email: c.email,
  company: c.company,
  companyName: c.companyName,
  plan: c.plan,
  box: c.box,
  state: c.state,
  holderId: c.holderId,
  area: c.area,
  mood: c.mood,
  language: c.language,
  startedAt: c.startedAt.toISOString(),
  lastMessageAt: c.lastMessageAt.toISOString(),
  escalatedAt: iso(c.escalatedAt),
  closedAt: iso(c.closedAt),
  consentAt: iso(c.consentAt),
})

const messageWire = (m: Message) => ({
  id: m.id,
  author: m.author,
  personId: m.personId,
  text: m.text,
  sources: m.sources,
  decisionIds: m.decisionIds,
  answers: m.answers,
  at: m.at.toISOString(),
  failedAt: iso(m.failedAt),
  failure: m.failure,
})

const gapWire = (g: Gap) => ({
  id: g.id,
  conversationId: g.conversationId,
  question: g.question,
  area: g.area,
  foundAt: g.foundAt.toISOString(),
  answeredAt: iso(g.answeredAt),
  answeredBy: g.answeredBy,
})

/** The line a company puts on its website (README); an instances site has none, its instances load the chat themselves. */
export const installLine = (origin: string, s: Pick<Site, 'id' | 'kind'>): string | null =>
  s.kind === 'website' ? `<script src="${origin}/pub/support/static/widget.js" data-site="${s.id}" async></script>` : null

const siteWire = (s: Site, origin: string) => ({
  id: s.id,
  name: s.name,
  kind: s.kind,
  allowedOrigins: s.allowedOrigins,
  passIssuer: s.passIssuer,
  installLine: installLine(origin, s),
  style: s.style,
  createdAt: s.createdAt.toISOString(),
})

const conversationSchema = z.object({
  id: z.string(),
  siteId: z.string(),
  tier: z.enum(TIERS),
  identity: z.object({ userId: z.string(), email: z.string().nullable(), name: z.string().nullable() }).nullable(),
  visitorIdentity: z.object({ email: z.string().nullable(), name: z.string().nullable() }).nullable().describe('The person as their eigenEnterprise instance states it (unsigned; customers channel only), else null.'),
  email: z.string().nullable(),
  company: z.string().nullable(),
  companyName: z.string().nullable(),
  plan: z.enum(PASS_PLANS).nullable(),
  box: z.string().nullable(),
  state: z.enum(CONVERSATION_STATES),
  holderId: z.string().nullable(),
  area: z.string().nullable(),
  mood: z.enum(MOODS).nullable(),
  language: z.string().nullable(),
  startedAt: z.string(),
  lastMessageAt: z.string(),
  escalatedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  consentAt: z.string().nullable(),
})

/** A chat's newest message for the list (its first 160 characters), or null when it has none. */
const lastSchema = z
  .object({ author: z.enum(['visitor', 'bot', 'person']), personId: z.string().nullable(), text: z.string(), at: z.string(), failed: z.boolean() })
  .nullable()
  .describe('The newest message: who wrote it, its first 160 characters, when, and whether it failed to be answered.')

const lastWire = (m: Message | undefined): z.infer<typeof lastSchema> =>
  m ? { author: m.author, personId: m.personId, text: m.text.slice(0, 160), at: m.at.toISOString(), failed: m.failedAt !== null } : null

const gapSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  question: z.string(),
  area: z.string().nullable(),
  foundAt: z.string(),
  answeredAt: z.string().nullable(),
  answeredBy: z.string().nullable(),
})

// ── Inputs ─────────────────────────────────────────────────────────────────────────────────────

const listInput = z
  .object({
    states: z.array(z.enum(CONVERSATION_STATES)).optional().describe('open, waiting (waiting for us), with_person, closed. Default: all but closed.'),
    tiers: z.array(z.enum(TIERS)).optional(),
    areas: z.array(z.string().min(1)).optional(),
    moods: z.array(z.enum(MOODS)).optional(),
    siteIds: z.array(id).max(50).optional().describe('Only chats on these sites (channels; support.sites_list).'),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .strict()

const conversationInput = z.object({ conversationId: id }).strict()
const replyInput = z.object({ conversationId: id, text: z.string().trim().min(1).max(10_000) }).strict()

const fileAnswerInput = z
  .object({
    question: z.string().trim().min(1).max(2_000),
    answer: z.string().trim().min(1).max(20_000),
    gapId: id.optional().describe('The knowledge gap this answers; it is marked answered once filed.'),
  })
  .strict()

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'a time as HH:MM')
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a day as YYYY-MM-DD')
const slotInput = z
  .object({ personId: id, weekday: z.number().int().min(1).max(7).describe('1 = Monday … 7 = Sunday'), start: HHMM, end: HHMM, timeZone: z.string().min(1) })
  .strict()
const dutySetInput = z.object({ defaultPersonId: id.nullable(), slots: z.array(slotInput).max(200) }).strict()
const overrideInput = z.union([
  z.object({ add: z.object({ personId: id.optional().describe('Default: you.'), from: DAY, to: DAY, timeZone: z.string().min(1) }).strict() }).strict(),
  z.object({ remove: id }).strict(),
])
const whoInput = z.object({ at: z.string().datetime({ offset: true }).optional().describe('ISO instant; default now.') }).strict()

/** An origin the widget may run on: https (or http on localhost), no path, normalised (`https://k.de`). */
export function originOf(raw: string): string {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new InputProblem('in_origin', { value: raw })
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new InputProblem('in_origin_https', { value: raw })
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) throw new InputProblem('in_origin_more', { value: raw })
  return u.origin
}

const originsInput = z.array(z.string().min(1).max(300)).max(50)
const issuerInput = z.string().min(1).max(300)
const siteCreateInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(SITE_KINDS).default('website').describe('website: a company website (allowed origins, anonymous visitors). instances: every hosted eigenEnterprise instance, proven by passes Cloud signs.'),
    allowedOrigins: originsInput.optional().describe('website only: the origins it may be embedded on (https://example.com).'),
    passIssuer: issuerInput.optional().describe('instances only: the https origin of the Cloud whose passes are trusted (https://cloud.eigenenterprise.app).'),
  })
  .strict()
const siteUpdateInput = z
  .object({ siteId: id, name: z.string().trim().min(1).max(100).optional(), allowedOrigins: originsInput.optional(), passIssuer: issuerInput.optional() })
  .strict()
const siteIdInput = z.object({ siteId: id }).strict()

const COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a colour as #RRGGBB')
const styleSchema = z
  .object({
    accentColor: COLOR.nullable(),
    backgroundColor: COLOR.nullable(),
    textColor: COLOR.nullable(),
    radius: z.number().int().min(0).max(32),
    position: z.enum(LAUNCHER_POSITIONS),
    launcherIcon: z.enum(LAUNCHER_ICONS),
    botName: z.string().trim().min(1).max(40),
    botAvatarUrl: z.string().url().startsWith('https://').nullable(),
    greeting: z.string().trim().min(1).max(300),
    suggestedQuestions: z.array(z.string().trim().min(1).max(120)).max(6),
  })
  .strict()
const styleSetInput = z.object({ siteId: id, style: styleSchema.partial().strict().describe('Only the fields to change. A null colour or avatar = the active Brand visual set’s.') }).strict()

const knowledgeSchema = z
  .object({
    websitePages: z.boolean().describe('The website’s published pages.'),
    driveFolderId: z.string().min(1).nullable().describe('One Drive folder (its id); null for none.'),
    wikiPages: z.array(z.string().min(1).max(200)).max(500).describe('Wiki pages marked for customers, by slug.'),
  })
  .strict()

const rulesSchema = z
  .object({
    areas: z.array(z.string().trim().min(1).max(60)).max(30).describe('The company’s support areas (Clef picks one per message; at least two, or none to skip the area).'),
    costCapCents: z.number().int().min(0).max(100_000).describe('AI cost cap per conversation, in cents.'),
    retentionMonths: z.number().int().min(1).max(120),
    bookingPageId: z.string().min(1).nullable().describe('The Calendar booking page the bot hands out: one of the company owner’s (support.booking_pages); null for none.'),
    docsUrl: z.string().url().startsWith('https://').nullable(),
    pickupMinutes: z.number().int().min(1).max(240).describe('Minutes the person on duty has before the default person is told.'),
    replyFrom: z.email().nullable().describe('The support mailbox email replies go out from: one of the Email module’s senders (support.reply_senders); null for none.'),
  })
  .strict()
const rulesSetInput = rulesSchema.partial().strict()

// ── Tools ──────────────────────────────────────────────────────────────────────────────────────

export function createSupportTools(deps: () => Promise<SupportDeps>): ToolDescriptor[] {
  return [
    {
      name: 'support.conversations_list',
      module: SUPPORT_MODULE_ID,
      summary:
        'Support chats from the website, newest message first: state (open = the AI answers, waiting = waiting for us, with_person = a person holds it, closed), tier (visitor, user, pro), area, mood, who holds it. Filter by states (default: all but closed), tiers, areas, moods, sites (the channel: a website, or eigenEnterprise customers). A customer chat names the company and its plan.',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: listInput,
      outputSchema: z.object({ conversations: z.array(conversationSchema.extend({ last: lastSchema })), people: z.record(z.string(), z.string()) }),
      handler: async (ctx, input) => {
        const i = listInput.parse(input)
        const d = await deps()
        const states = i.states ?? CONVERSATION_STATES.filter((s) => s !== 'closed')
        const cs = await d.store.conversations({ states, tiers: i.tiers, areas: i.areas, moods: i.moods, siteIds: i.siteIds, limit: i.limit })
        const last = await d.store.lastMessages(cs.map((c) => c.id))
        return {
          conversations: cs.map((c) => ({ ...conversationWire(c), last: lastWire(last.get(c.id)) })),
          people: await namesOf(d, [...cs.map((c) => c.holderId), ...[...last.values()].map((m) => m.personId)]),
        }
      },
    },
    {
      name: 'support.conversation_get',
      module: SUPPORT_MODULE_ID,
      summary:
        'One support chat: the visitor (tier; on the customers channel the company, its plan and the person as their instance states them; email), its state and holder, every message (visitor, bot or person) with the sources an AI answer rests on and Clef’s answers about each message, and its knowledge gaps.',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: conversationInput,
      handler: async (ctx, input) => {
        const { conversationId } = conversationInput.parse(input)
        const d = await deps()
        const c = await conversationOf(ctx, d, conversationId)
        const [messages, gaps] = await Promise.all([d.store.messages(c.id), d.store.gaps({ open: false })])
        return {
          conversation: conversationWire(c),
          messages: messages.map(messageWire),
          gaps: gaps.filter((g) => g.conversationId === c.id).map(gapWire),
          people: await namesOf(d, [c.holderId, ...messages.map((m) => m.personId)]),
        }
      },
    },
    {
      name: 'support.take_over',
      module: SUPPORT_MODULE_ID,
      summary:
        'Take a support chat over: you hold it, the visitor sees you joined and the bot goes quiet until you hand it back (support.hand_back). Only a person takes over. Refused when someone else holds it or it is closed.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Took a support chat over',
      permission: MEMBERS,
      inputSchema: conversationInput,
      outputSchema: z.object({ conversation: conversationSchema }),
      handler: async (ctx, input) => {
        const { conversationId } = conversationInput.parse(input)
        const me = await personOf(ctx, 'srv_person_take_over')
        const d = await deps()
        const c = await conversationOf(ctx, d, conversationId)
        if (c.state === 'closed') throw await refusal(ctx, 'data_conflict', 'srv_closed')
        if (c.state === 'with_person') {
          if (c.holderId === me) return { conversation: conversationWire(c) }
          throw await refusal(ctx, 'data_conflict', 'srv_held_by_other', {}, { holderId: c.holderId })
        }
        const next = await d.store.updateConversation(c.id, { state: 'with_person', holderId: me })
        await d.emit('support.taken_over', { conversationId: c.id, personId: me, tier: c.tier })
        await d.feed.publish(c.id, { type: 'person_joined', name: (await namesOf(d, [me]))[me] ?? '' })
        return { conversation: conversationWire(next) }
      },
    },
    {
      name: 'support.reply',
      module: SUPPORT_MODULE_ID,
      summary: 'Write to the visitor in a support chat you hold (support.take_over first). Your words go out as yours.',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: () => 'Replied in a support chat',
      permission: MEMBERS,
      inputSchema: replyInput,
      handler: async (ctx, input) => {
        const i = replyInput.parse(input)
        const me = await personOf(ctx, 'srv_person_reply')
        const d = await deps()
        const c = await conversationOf(ctx, d, i.conversationId)
        if (c.state !== 'with_person' || c.holderId !== me) throw await refusal(ctx, 'data_conflict', 'srv_take_over_first')
        const at = d.now()
        const m = await d.store.addMessage({ conversationId: c.id, author: 'person', personId: me, text: i.text, sources: [], decisionIds: [], answers: {}, at })
        await d.store.updateConversation(c.id, { lastMessageAt: at })
        await d.feed.publish(c.id, { type: 'message', id: m.id, author: 'person', authorName: (await namesOf(d, [me]))[me] ?? null, text: m.text, sources: [], at: at.toISOString() })
        return { message: messageWire(m) }
      },
    },
    {
      name: 'support.hand_back',
      module: SUPPORT_MODULE_ID,
      summary: 'Hand a support chat you hold back to the AI: it answers again. An admin may hand back anyone’s.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Handed a support chat back to the AI',
      permission: MEMBERS,
      inputSchema: conversationInput,
      outputSchema: z.object({ conversation: conversationSchema }),
      handler: async (ctx, input) => {
        const { conversationId } = conversationInput.parse(input)
        const d = await deps()
        const c = await conversationOf(ctx, d, conversationId)
        if (c.state !== 'with_person') throw await refusal(ctx, 'data_conflict', 'srv_nobody_holds')
        if (c.holderId !== ctx.principal.id && !isAdmin(ctx)) throw await refusal(ctx, 'permission_denied', 'srv_hand_back_holder')
        const next = await d.store.updateConversation(c.id, { state: 'open', holderId: null })
        await d.feed.publish(c.id, { type: 'person_left' })
        return { conversation: conversationWire(next) }
      },
    },
    {
      name: 'support.close',
      module: SUPPORT_MODULE_ID,
      summary: 'Close a support chat: done, nobody holds it, the bot stops. Refused when it is closed already.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Closed a support chat',
      permission: MEMBERS,
      inputSchema: conversationInput,
      outputSchema: z.object({ conversation: conversationSchema }),
      handler: async (ctx, input) => {
        const { conversationId } = conversationInput.parse(input)
        const d = await deps()
        const c = await conversationOf(ctx, d, conversationId)
        if (c.state === 'closed') throw await refusal(ctx, 'data_conflict', 'srv_closed_already')
        if (c.state === 'with_person' && c.holderId !== ctx.principal.id && !isAdmin(ctx))
          throw await refusal(ctx, 'permission_denied', 'srv_close_holder')
        const next = await d.store.updateConversation(c.id, { state: 'closed', holderId: null, closedAt: d.now() })
        await d.emit('support.closed', { conversationId: c.id, by: ctx.principal.id, tier: c.tier })
        await d.feed.publish(c.id, { type: 'closed' })
        return { conversation: conversationWire(next) }
      },
    },
    {
      name: 'support.file_answer',
      module: SUPPORT_MODULE_ID,
      summary:
        'File an answer into Support’s desk answers (the support knowledge the AI searches, not the wiki), so the AI answers it next time. With gapId, that knowledge gap is marked answered.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Filed a support desk answer',
      permission: MEMBERS,
      inputSchema: fileAnswerInput,
      handler: async (ctx, input) => {
        const i = fileAnswerInput.parse(input)
        const d = await deps()
        if (i.gapId) {
          const g = await d.store.gap(i.gapId)
          if (!g) throw await refusal(ctx, 'data_not_found', 'srv_no_gap', { id: i.gapId })
          if (g.answeredAt) throw await refusal(ctx, 'data_conflict', 'srv_gap_answered')
        }
        const filed = await d.fileDeskAnswer(ctx, { question: i.question, answer: i.answer, gapId: i.gapId ?? null })
        const gap = i.gapId ? gapWire(await d.store.answerGap(i.gapId, ctx.principal.id, d.now())) : null
        return { filed, gap }
      },
    },
    {
      name: 'support.gaps_list',
      module: SUPPORT_MODULE_ID,
      summary: 'Knowledge gaps: questions the AI could not answer from the support knowledge, grouped by area (newest first), for the team to answer into the knowledge (support.file_answer). open: only unanswered (default).',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: z.object({ open: z.boolean().default(true) }).strict(),
      outputSchema: z.object({ areas: z.array(z.object({ area: z.string().nullable(), gaps: z.array(gapSchema) })) }),
      handler: async (ctx, input) => {
        const { open } = z.object({ open: z.boolean().default(true) }).strict().parse(input)
        const d = await deps()
        const groups = new Map<string | null, Gap[]>()
        for (const g of await d.store.gaps({ open })) groups.set(g.area, [...(groups.get(g.area) ?? []), g])
        const areas = [...groups.entries()]
          .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
          .map(([area, gaps]) => ({ area, gaps: gaps.map(gapWire) }))
        return { areas }
      },
    },
    {
      name: 'support.duty_get',
      module: SUPPORT_MODULE_ID,
      summary: 'Support duty: the default person (told when nobody on duty picks up in time), the weekly slots (weekday 1 = Monday, HH:MM–HH:MM in a time zone), the date-range overrides ("covering"), and the members who can be put on duty.',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: none,
      handler: async (ctx, input) => {
        none.parse(input)
        const d = await deps()
        const duty = await d.store.duty()
        return {
          ...duty,
          overrides: duty.overrides.map((o) => ({ ...o, createdAt: o.createdAt.toISOString() })),
          people: await namesOf(d, [duty.defaultPersonId, ...duty.slots.map((s) => s.personId), ...duty.overrides.map((o) => o.personId)]),
          /** Everyone who can be put on duty (the settings page's person picker). */
          members: (await d.members()).map((m) => ({ id: m.id, name: m.name })),
        }
      },
    },
    {
      name: 'support.duty_set',
      module: SUPPORT_MODULE_ID,
      summary:
        'Set support duty: the default person and every weekly slot (replaces all slots; overrides stay). A slot: personId, weekday (1 = Monday … 7 = Sunday), start and end as HH:MM (end exclusive, 24:00 allowed), timeZone (IANA, e.g. Europe/Berlin). Everyone named must be a member.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Set the support duty',
      permission: ADMIN,
      inputSchema: dutySetInput,
      handler: async (ctx, input) => {
        const i = dutySetInput.parse(input)
        const d = await deps()
        const slots = i.slots.map((s) => ({ ...s, weekday: s.weekday as 1 | 2 | 3 | 4 | 5 | 6 | 7 }))
        await asInput(ctx, () => slots.forEach((s) => assertSlot(s)))
        await assertMembers(ctx, d, [...(i.defaultPersonId ? [i.defaultPersonId] : []), ...slots.map((s) => s.personId)])
        const duty = await d.store.setDuty(i.defaultPersonId, slots)
        return { ...duty, overrides: duty.overrides.map((o) => ({ ...o, createdAt: o.createdAt.toISOString() })) }
      },
    },
    {
      name: 'support.duty_override',
      module: SUPPORT_MODULE_ID,
      summary:
        'Cover support duty for a while, or stop covering: {"add": {from, to, timeZone, personId?}} puts a person on duty all day from `from` through `to` (YYYY-MM-DD, in timeZone), ahead of the weekly slots; {"remove": overrideId} removes one. You cover for yourself; an admin may set it for anyone.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input) => ((input as { remove?: string }).remove ? 'Removed a support duty override' : 'Added a support duty override'),
      permission: MEMBERS,
      inputSchema: overrideInput,
      handler: async (ctx, input) => {
        const i = overrideInput.parse(input)
        const d = await deps()
        if ('remove' in i) {
          const o = (await d.store.duty()).overrides.find((x) => x.id === i.remove)
          if (!o) throw await refusal(ctx, 'data_not_found', 'srv_no_override', { id: i.remove })
          if (o.personId !== ctx.principal.id && !isAdmin(ctx)) throw await refusal(ctx, 'permission_denied', 'srv_override_remove')
          await d.store.removeOverride(o.id)
          return { removed: o.id }
        }
        const personId = i.add.personId ?? await personOf(ctx, 'srv_person_cover')
        if (personId !== ctx.principal.id && !isAdmin(ctx)) throw await refusal(ctx, 'permission_denied', 'srv_override_self')
        const o = { personId, from: i.add.from, to: i.add.to, timeZone: i.add.timeZone, createdBy: ctx.principal.id, createdAt: d.now() }
        await asInput(ctx, () => assertOverride(o))
        await assertMembers(ctx, d, [personId])
        const added = await d.store.addOverride(o)
        return { added: { ...added, createdAt: added.createdAt.toISOString() } }
      },
    },
    {
      name: 'support.who_is_on_duty',
      module: SUPPORT_MODULE_ID,
      summary:
        'Who is on support duty now (or at `at`): the person and whether by an override or a weekly slot, until when; the default person as fallback; and, when nobody is on duty, when the next slot or override begins (within 8 days).',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: whoInput,
      handler: async (ctx, input) => {
        const i = whoInput.parse(input)
        const d = await deps()
        const duty = await d.store.duty()
        const a = whoIsOnDuty(i.at ? new Date(i.at) : d.now(), duty.slots, duty.overrides, duty.defaultPersonId)
        return {
          onDuty: a.onDuty ? { ...a.onDuty, until: a.onDuty.until.toISOString() } : null,
          fallback: a.fallback,
          nextAt: iso(a.nextAt),
          people: await namesOf(d, [a.onDuty?.personId ?? null, a.fallback]),
        }
      },
    },
    {
      name: 'support.sites_list',
      module: SUPPORT_MODULE_ID,
      summary:
        'The sites (channels) the support chat runs on: id (the public data-site of the widget line), name, kind (website: allowed origins, anonymous visitors; instances: every hosted eigenEnterprise instance, proven by Cloud-signed passes from passIssuer), style, and installLine: the line to put right before </body> on every page of a website (null for instances).',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: none,
      handler: async (ctx, input) => {
        none.parse(input)
        const d = await deps()
        const origin = await d.installOrigin()
        return { sites: (await d.store.sites()).map((s) => siteWire(s, origin)) }
      },
    },
    {
      name: 'support.ai_readiness',
      module: SUPPORT_MODULE_ID,
      summary:
        'Whether the company’s AI can run the support chat: the decision, chat and embedding slots (Settings → AI) each resolve, checked without a model call. ready, and each problem with its slot and the reason. While not ready no site can be added and the website line stays hidden.',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: none,
      handler: async (ctx, input) => {
        none.parse(input)
        const r = await (await deps()).aiReadiness()
        return { ready: r.ready, problems: r.problems }
      },
    },
    {
      name: 'support.site_create',
      module: SUPPORT_MODULE_ID,
      summary:
        'Add a site for the support chat. kind website (default): a name and the origins it may be embedded on (https://example.com); every chat there is an anonymous visitor (AI only). kind instances: a name and passIssuer, the https origin of the eigenEnterprise Cloud whose signed passes say which company and plan a chat is from (no origins); at most one, and an instance’s widget reaches it with its pass alone (no site id). Returns the site with its public id. No secret.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input) => `Added the support site ${(input as { name?: string }).name ?? ''}`.trim(),
      permission: ADMIN,
      inputSchema: siteCreateInput,
      handler: async (ctx, input) => {
        const i = siteCreateInput.parse(input)
        const d = await deps()
        // No site (so no widget line) while the company's AI cannot run the pipeline (plan/phase-support-channels.md §9).
        const ready = await d.aiReadiness()
        if (!ready.ready) throw toolRefusal('not_configured', notReadyText(ready, await toolLocale(ctx)), { problems: ready.problems })
        const at = d.now()
        if (i.kind === 'website') {
          if (i.passIssuer !== undefined) throw await refusal(ctx, 'invalid_input', 'srv_website_no_issuer')
          const allowedOrigins = [...new Set(await asInput(ctx, () => (i.allowedOrigins ?? []).map(originOf)))]
          const site = await d.store.addSite({ id: d.newSiteId(), name: i.name, kind: 'website', allowedOrigins, passIssuer: null, style: DEFAULT_STYLE, createdAt: at })
          return { site: siteWire(site, await d.installOrigin()) }
        }
        if (i.allowedOrigins?.length) throw await refusal(ctx, 'invalid_input', 'srv_instances_no_origins')
        if (i.passIssuer === undefined) throw await refusal(ctx, 'invalid_input', 'srv_instances_needs_issuer')
        const passIssuer = await asInput(ctx, () => issuerOf(i.passIssuer!))
        // One channel for every hosted instance: a pass with no site id goes to it (public/surface.ts).
        if ((await d.store.sites()).some((s) => s.kind === 'instances'))
          throw await refusal(ctx, 'invalid_input', 'srv_one_instances')
        const site = await d.store.addSite({ id: d.newSiteId(), name: i.name, kind: 'instances', allowedOrigins: [], passIssuer, style: DEFAULT_STYLE, createdAt: at })
        return { site: siteWire(site, await d.installOrigin()) }
      },
    },
    // The per-site secret is gone (owner, 2026-12-17; plan/phase-support-channels.md §1). These two stay
    // registered with their old input so a caller of the old contract gets a clear refusal, not an
    // unknown tool, until the core's deprecation window for them ends.
    {
      name: 'support.site_secret_reveal',
      module: SUPPORT_MODULE_ID,
      summary:
        'Deprecated: support sites have no secret any more, so this always refuses. A website chat is anonymous; an eigenEnterprise customer’s chat is proven by the pass from eigenEnterprise Cloud (support.site_create kind instances).',
      auditClass: 'read',
      permission: ADMIN,
      inputSchema: siteIdInput,
      handler: async (ctx, input) => {
        siteIdInput.parse(input)
        throw await refusal(ctx, 'data_not_found', 'srv_secret_gone')
      },
    },
    {
      name: 'support.site_secret_rotate',
      module: SUPPORT_MODULE_ID,
      summary:
        'Deprecated: support sites have no secret any more, so this always refuses and changes nothing. A website chat is anonymous; an eigenEnterprise customer’s chat is proven by the pass from eigenEnterprise Cloud (support.site_create kind instances).',
      auditClass: 'mutate',
      approvalRisk: 'destructive',
      activity: () => 'Tried to rotate a support site’s secret (there is none any more)',
      permission: ADMIN,
      inputSchema: siteIdInput,
      handler: async (ctx, input) => {
        siteIdInput.parse(input)
        throw await refusal(ctx, 'data_not_found', 'srv_secret_gone')
      },
    },
    {
      name: 'support.site_update',
      module: SUPPORT_MODULE_ID,
      summary:
        'Rename a support site; for a website replace its allowed origins (https://example.com; the chat refuses to open inside any other site); for an instances site replace its pass issuer (an https origin). The kind stays.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Changed a support site',
      permission: ADMIN,
      inputSchema: siteUpdateInput,
      handler: async (ctx, input) => {
        const i = siteUpdateInput.parse(input)
        const d = await deps()
        const site = await siteOf(ctx, d, i.siteId)
        const patch: Partial<Pick<Site, 'name' | 'allowedOrigins' | 'passIssuer'>> = {}
        if (i.name !== undefined) patch.name = i.name
        if (i.allowedOrigins !== undefined) {
          if (site.kind !== 'website') throw await refusal(ctx, 'invalid_input', 'srv_instances_no_origins')
          patch.allowedOrigins = [...new Set(await asInput(ctx, () => i.allowedOrigins!.map(originOf)))]
        }
        if (i.passIssuer !== undefined) {
          if (site.kind !== 'instances') throw await refusal(ctx, 'invalid_input', 'srv_website_no_issuer')
          patch.passIssuer = await asInput(ctx, () => issuerOf(i.passIssuer!))
        }
        return { site: siteWire(await d.store.updateSite(i.siteId, patch), await d.installOrigin()) }
      },
    },
    {
      name: 'support.style_get',
      module: SUPPORT_MODULE_ID,
      summary: 'How a site’s support chat looks: colours (null = the brand’s), corner radius, position, launcher icon, bot name and avatar, greeting, suggested first questions.',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: siteIdInput,
      outputSchema: z.object({ siteId: z.string(), style: styleSchema }),
      handler: async (ctx, input) => {
        const { siteId } = siteIdInput.parse(input)
        const d = await deps()
        return { siteId, style: (await siteOf(ctx, d, siteId)).style }
      },
    },
    {
      name: 'support.style_set',
      module: SUPPORT_MODULE_ID,
      summary:
        'Restyle a site’s support chat: give only the fields to change (accentColor/backgroundColor/textColor #RRGGBB or null for the brand’s, radius 0–32, position bottom-right|bottom-left, launcherIcon chat|help|sparkle, botName, botAvatarUrl https or null, greeting, suggestedQuestions up to 6). The website picks it up without a redeploy.',
      auditClass: 'mutate',
      approvalRisk: 'public',
      activity: () => 'Restyled a support chat',
      permission: ADMIN,
      inputSchema: styleSetInput,
      outputSchema: z.object({ siteId: z.string(), style: styleSchema }),
      handler: async (ctx, input) => {
        const i = styleSetInput.parse(input)
        const d = await deps()
        const site = await siteOf(ctx, d, i.siteId)
        const style = styleSchema.parse({ ...site.style, ...i.style })
        return { siteId: i.siteId, style: (await d.store.updateSite(i.siteId, { style })).style }
      },
    },
    {
      name: 'support.knowledge_sources_get',
      module: SUPPORT_MODULE_ID,
      summary: 'What the support AI may answer from (an allowlist, never the whole brain): the website’s published pages (on/off), one Drive folder, and wiki pages marked for customers.',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: none,
      outputSchema: knowledgeSchema,
      handler: async (ctx, input) => {
        none.parse(input)
        return (await deps()).store.knowledgeSources()
      },
    },
    {
      name: 'support.knowledge_sources_set',
      module: SUPPORT_MODULE_ID,
      summary: 'Set what the support AI may answer from: websitePages (true/false), driveFolderId (one folder the company owner can open, support.drive_folders, or null; its own files, not its subfolders), wikiPages (slugs of wiki pages for customers). Replaces the whole allowlist.',
      auditClass: 'mutate',
      approvalRisk: 'public',
      activity: () => 'Changed the support knowledge sources',
      permission: ADMIN,
      inputSchema: knowledgeSchema,
      outputSchema: knowledgeSchema,
      handler: async (ctx, input) => {
        const k = knowledgeSchema.parse(input)
        const d = await deps()
        // A folder kept as it was is not checked again: the other sources can still be changed.
        if (k.driveFolderId && k.driveFolderId !== (await d.store.knowledgeSources()).driveFolderId && !(await d.ownerOpensFolder(k.driveFolderId)))
          throw await refusal(ctx, 'invalid_input', 'srv_folder_not_owner')
        const set = await d.store.setKnowledgeSources({ ...k, wikiPages: [...new Set(k.wikiPages)] })
        await d.knowledgeChanged()
        return set
      },
    },
    {
      name: 'support.rules_get',
      module: SUPPORT_MODULE_ID,
      summary:
        'Support rules: the support areas, AI cost cap per conversation (cents), retention (months), the booking page the bot hands out, the docs link, the pickup time before the default person is told, the sender email replies go out from, and which tiers can reach a person (pro only, for now).',
      auditClass: 'read',
      permission: MEMBERS,
      inputSchema: none,
      handler: async (ctx, input) => {
        none.parse(input)
        const rules = await (await deps()).store.rules()
        return { ...rules, tiers: Object.fromEntries(TIERS.map((t) => [t, { reachesPerson: reachesPerson(t) }])) }
      },
    },
    {
      name: 'support.rules_set',
      module: SUPPORT_MODULE_ID,
      summary:
        'Change support rules (only the fields given): areas (at least two, or none), costCapCents, retentionMonths, bookingPageId (one of the company owner’s, support.booking_pages, or null), docsUrl (https or null), pickupMinutes, replyFrom (the sender email replies go out from, support.reply_senders, or null). Which tiers reach a person is not a setting yet: pro only.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Changed the support rules',
      permission: ADMIN,
      inputSchema: rulesSetInput,
      outputSchema: rulesSchema,
      handler: async (ctx, input) => {
        const i = rulesSetInput.parse(input)
        const d = await deps()
        const next = rulesSchema.parse({ ...(await d.store.rules()), ...i })
        if (next.areas.length === 1) throw await refusal(ctx, 'invalid_input', 'srv_areas_two')
        if (new Set(next.areas).size !== next.areas.length) throw await refusal(ctx, 'invalid_input', 'srv_areas_repeat')
        if (i.bookingPageId) {
          const page = (await d.bookingPages()).find((p) => p.id === i.bookingPageId)
          if (!page) throw await refusal(ctx, 'invalid_input', 'srv_booking_not_owner', { id: i.bookingPageId })
          if (!page.active) throw await refusal(ctx, 'invalid_input', 'srv_booking_off', { title: page.title })
        }
        if (i.replyFrom && !(await d.senders(ctx)).some((x) => x.address.toLowerCase() === i.replyFrom!.toLowerCase()))
          throw await refusal(ctx, 'invalid_input', 'srv_sender_unknown', { address: i.replyFrom })
        return d.store.setRules(next)
      },
    },
    {
      name: 'support.reply_by_email',
      module: SUPPORT_MODULE_ID,
      summary:
        'Answer a support chat that waits for us (escalated, nobody on duty) by email to the visitor’s address, from the support sender in the rules (replyFrom), through the Email module (its permission and approval apply). Your words are stored in the chat as yours, so the visitor also sees them when they come back.',
      auditClass: 'external',
      approvalRisk: 'external',
      activity: () => 'Answered a support chat by email',
      permission: MEMBERS,
      inputSchema: replyInput,
      handler: async (ctx, input) => {
        const i = replyInput.parse(input)
        const me = await personOf(ctx, 'srv_person_email')
        const d = await deps()
        const c = await conversationOf(ctx, d, i.conversationId)
        if (c.state !== 'waiting') throw await refusal(ctx, 'data_conflict', 'srv_email_only_waiting')
        if (!c.email) throw await refusal(ctx, 'data_conflict', 'srv_no_visitor_email')
        const from = (await d.store.rules()).replyFrom
        if (!from) throw await refusal(ctx, 'invalid_input', 'srv_no_sender')
        const site = await d.store.site(c.siteId)
        if (!site) throw new Error(`support: conversation ${c.id} names a missing site ${c.siteId}`)
        // Sent first: a failed or refused send stores nothing, so the chat never shows a reply that did not go out.
        await d.sendMail(ctx, { to: c.email, from, replyTo: from, ...emailReply(c.language, site.style.botName, i.text) })
        const at = d.now()
        const m = await d.store.addMessage({ conversationId: c.id, author: 'person', personId: me, text: i.text, sources: [], decisionIds: [], answers: {}, at })
        await d.store.updateConversation(c.id, { lastMessageAt: at })
        await d.feed.publish(c.id, { type: 'message', id: m.id, author: 'person', authorName: (await namesOf(d, [me]))[me] ?? null, text: m.text, sources: [], at: at.toISOString() })
        return { message: messageWire(m), sentTo: c.email, from }
      },
    },
    {
      name: 'support.booking_pages',
      module: SUPPORT_MODULE_ID,
      summary:
        'The booking pages the support bot may hand out: exactly the company owner’s Calendar booking pages (the bot hands its link out as the owner), with title, whether it is on, and its public link.',
      auditClass: 'read',
      permission: ADMIN,
      inputSchema: none,
      handler: async (ctx, input) => {
        none.parse(input)
        return { pages: await (await deps()).bookingPages() }
      },
    },
    {
      name: 'support.drive_folders',
      module: SUPPORT_MODULE_ID,
      summary:
        'Browse Drive’s folders, as you see them, to choose the one the support AI answers from (support.knowledge_sources_set): the folders in folderId (omit for the top level, with folders shared with you), the path to it, and how many files it holds itself.',
      auditClass: 'read',
      permission: ADMIN,
      inputSchema: z.object({ folderId: id.nullable().default(null) }).strict(),
      handler: async (ctx, input) => {
        const { folderId } = z.object({ folderId: id.nullable().default(null) }).strict().parse(input)
        return (await deps()).driveFolders(ctx, folderId)
      },
    },
    {
      name: 'support.reply_senders',
      module: SUPPORT_MODULE_ID,
      summary: 'The addresses a support email reply can go out from: the Email module’s senders (email.sender_list), the default marked.',
      auditClass: 'read',
      permission: ADMIN,
      inputSchema: none,
      handler: async (ctx, input) => {
        none.parse(input)
        return { senders: await (await deps()).senders(ctx) }
      },
    },
  ]
}
