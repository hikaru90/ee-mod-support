/**
 * The Support module (plan/phase-support.md): a chat on the company's website, answered by AI from an
 * allowlist of knowledge, escalated to the person on duty for `pro` visitors.
 *
 * This repo holds everything a person on the team uses: the desk (conversations, take over, reply,
 * hand back, close, file an answer, knowledge gaps), duty, rules, sites, style and knowledge sources.
 * The visitor side (widget, public endpoints, the answering pipeline) comes with the core's visitor
 * surface (plan §7) and is not here yet.
 *
 * Shape (AGENTS.md "decision shape picks the engine"): who is on duty and whether to escalate are
 * plain rules (duty.ts, escalation.ts) over Clef's answers (decision-kinds.ts); no model here.
 */

export const SUPPORT_MODULE_ID = 'support'

/** The company AI slots Support needs (plan/phase-support-channels.md §9): Clef decides, the LLM writes, the knowledge is embedded. */
export const SUPPORT_AI_SLOTS = ['decision', 'chat', 'embedding'] as const

export const SUPPORT_TOOL_NAMES = [
  'support.conversations_list',
  'support.conversation_get',
  'support.take_over',
  'support.reply',
  'support.hand_back',
  'support.close',
  'support.file_answer',
  'support.gaps_list',
  'support.duty_get',
  'support.duty_set',
  'support.duty_override',
  'support.who_is_on_duty',
  'support.sites_list',
  'support.site_create',
  'support.site_update',
  'support.site_secret_reveal',
  'support.site_secret_rotate',
  'support.style_get',
  'support.style_set',
  'support.knowledge_sources_get',
  'support.knowledge_sources_set',
  'support.rules_get',
  'support.rules_set',
  'support.reply_by_email',
  'support.booking_pages',
  'support.drive_folders',
  'support.reply_senders',
  'support.ai_readiness',
] as const
export type SupportToolName = (typeof SUPPORT_TOOL_NAMES)[number]

/** The events the module emits (declared in published/shell.ts). */
export const SUPPORT_EVENTS = [
  'support.conversation_started',
  'support.escalated',
  'support.taken_over',
  'support.closed',
  'support.gap_found',
] as const
export type SupportEvent = (typeof SUPPORT_EVENTS)[number]

export const SUPPORT_PAGE = '/m/support'
export const SUPPORT_SETTINGS_PAGE = '/m/support/settings'

// ── Tiers (plan §1): from who the visitor is, never from what they type ────────────────────────

export const TIERS = ['visitor', 'user', 'pro'] as const
export type Tier = (typeof TIERS)[number]

// ── Conversations (plan §3.3) ──────────────────────────────────────────────────────────────────

/** open: the AI answers · waiting: waiting for us (escalated, nobody holds it) · with_person: a person holds it · closed. */
export const CONVERSATION_STATES = ['open', 'waiting', 'with_person', 'closed'] as const
export type ConversationState = (typeof CONVERSATION_STATES)[number]

export const MOODS = ['calm', 'unsure', 'annoyed', 'angry'] as const
export type Mood = (typeof MOODS)[number]

export const AUTHORS = ['visitor', 'bot', 'person'] as const
export type Author = (typeof AUTHORS)[number]

/**
 * Who a `user`/`pro` visitor says they are: the name and email the company's instance sent with the
 * pass (plan/phase-support-channels.md §2). Unsigned: the pass proves the company, not the person.
 */
export type VisitorIdentity = { email: string | null; name: string | null }

/** The Cloud plan a pass names: pro = any paid plan, free = Free. */
export const PASS_PLANS = ['pro', 'free'] as const
export type PassPlan = (typeof PASS_PLANS)[number]

export type Conversation = {
  id: string
  siteId: string
  /** The widget's per-visitor session: the SHA-256 (hex) of the visitor's opaque token, never the token. */
  visitorSession: string
  tier: Tier
  identity: VisitorIdentity | null
  /** An email the visitor left (support.ask_email) or their identity's. */
  email: string | null
  /** From the verified pass on an `instances` site (Cloud's company id, its name, plan, fleet box); null on a website. */
  company: string | null
  companyName: string | null
  plan: PassPlan | null
  box: string | null
  state: ConversationState
  /** The person holding it (state with_person), else null. */
  holderId: string | null
  /** The support area of the latest classified message (rules.areas), null before one. */
  area: string | null
  /** Clef's mood over the conversation, null before one. */
  mood: Mood | null
  /** The visitor's language as the widget reported it (BCP 47), null when unknown. */
  language: string | null
  startedAt: Date
  lastMessageAt: Date
  escalatedAt: Date | null
  closedAt: Date | null
  /** When the bot asked for an email (the chat page then shows the consent line with the email form), null before. */
  emailAskedAt: Date | null
  /** When the visitor gave their email after seeing the consent line (plan §2.4); a contact is made only with it. */
  consentAt: Date | null
}

/** A source an AI answer rests on (a website page, a Drive file, a wiki page, a desk answer a person filed). */
export type MessageSource = { kind: 'website' | 'drive' | 'wiki' | 'desk'; ref: string; title: string; url: string | null }

export type Message = {
  id: string
  conversationId: string
  author: Author
  /** The person who wrote it (author person), else null. */
  personId: string | null
  text: string
  sources: MessageSource[]
  /** The kernel decision-log ids of Clef's answers about this message (plan §6). */
  decisionIds: string[]
  /** Clef's answers about this message, by kind id (for the desk; the decision log is the record). */
  answers: Record<string, string>
  at: Date
  /**
   * A visitor message the pipeline could not answer because the company's AI is not ready (a slot does
   * not resolve, plan/phase-support-channels.md §9): when, and the core's sentences why. Null otherwise.
   */
  failedAt: Date | null
  failure: string | null
}

/** What a new message is stored with: it has not failed yet. */
export type NewMessage = Omit<Message, 'id' | 'failedAt' | 'failure'>

// ── Knowledge gaps (plan §3.3) ─────────────────────────────────────────────────────────────────

export type Gap = {
  id: string
  conversationId: string
  messageId: string
  question: string
  area: string | null
  foundAt: Date
  /** Set when an answer was filed for it (support.file_answer). */
  answeredAt: Date | null
  answeredBy: string | null
}

// ── Duty (plan §3.4) ───────────────────────────────────────────────────────────────────────────

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

/** A weekly slot: `personId` is on duty on `weekday` from `start` until `end` (HH:MM, end exclusive, `24:00` allowed) in `timeZone`. */
export type DutySlot = { id: string; personId: string; weekday: Weekday; start: string; end: string; timeZone: string }

/** "I'm covering": `personId` is on duty all day from `from` through `to` (YYYY-MM-DD, inclusive) in `timeZone`. */
export type DutyOverride = { id: string; personId: string; from: string; to: string; timeZone: string; createdBy: string; createdAt: Date }

export type Duty = {
  /** The default person (owner at setup): who is told when nobody on duty picks up in time. Null until set. */
  defaultPersonId: string | null
  slots: DutySlot[]
  overrides: DutyOverride[]
}

// ── Rules (plan §5 rules_set) ──────────────────────────────────────────────────────────────────

export type Rules = {
  /** The company's support areas (support.message_area's choices), in order. */
  areas: string[]
  /** AI cost cap per conversation, in cents; over it the bot stops answering and says so. */
  costCapCents: number
  /** Visitor chats are deleted after this many months. */
  retentionMonths: number
  /** The Calendar booking page the bot hands out (its id), null for none. */
  bookingPageId: string | null
  /** The docs link the bot gives with "I can't answer that", null for none. */
  docsUrl: string | null
  /** Minutes the person on duty has to take over before the default person is told. */
  pickupMinutes: number
  /** The support mailbox a person's email reply goes out from: one of the Email module's senders (email.sender_list), null for none. */
  replyFrom: string | null
}

// ── Sites, style, knowledge (plan §3.1, §3.5, §4.1) ────────────────────────────────────────────

export const LAUNCHER_POSITIONS = ['bottom-right', 'bottom-left'] as const
export type LauncherPosition = (typeof LAUNCHER_POSITIONS)[number]

export const LAUNCHER_ICONS = ['chat', 'help', 'sparkle'] as const
export type LauncherIcon = (typeof LAUNCHER_ICONS)[number]

/**
 * How the widget looks (style is data, plan §3.5). Null colours/avatar: the active Brand visual set's
 * (resolved when the widget is served, so a brand change restyles the widget without a save here).
 */
export type Style = {
  accentColor: string | null
  backgroundColor: string | null
  textColor: string | null
  /** Corner radius in px. */
  radius: number
  position: LauncherPosition
  launcherIcon: LauncherIcon
  botName: string
  /** An image URL, null for the brand's mark. */
  botAvatarUrl: string | null
  greeting: string
  suggestedQuestions: string[]
}

/**
 * A site's kind (plan/phase-support-channels.md §4): `website` = a company's own website (allowed
 * origins, anonymous visitors, always tier `visitor`); `instances` = every hosted eigenEnterprise
 * instance as one channel: a chat needs a pass signed by the trusted Cloud (`passIssuer`), no origin list.
 */
export const SITE_KINDS = ['website', 'instances'] as const
export type SiteKind = (typeof SITE_KINDS)[number]

export type Site = {
  id: string
  name: string
  kind: SiteKind
  /** website: origins the widget may be embedded on (`https://example.com`); the iframe refuses any other parent. instances: always empty. */
  allowedOrigins: string[]
  /** instances: the https origin of the Cloud whose passes are trusted (`https://cloud.eigenenterprise.app`); website: null. */
  passIssuer: string | null
  style: Style
  createdAt: Date
}

/** At most one `instances` site: a pass without a site id goes to it (both stores refuse a second; index site_one_instances). */
export const ONE_INSTANCES_SITE = 'There is already an eigenEnterprise-customers channel; there can be only one.'

/** A site's kind decides its fields (both stores check it on every write; the table has the same CHECK). */
export function assertSiteShape(s: Pick<Site, 'id' | 'kind' | 'allowedOrigins' | 'passIssuer'>): void {
  if (s.kind === 'website' && s.passIssuer !== null) throw new Error(`Support site ${s.id} is a website: it has no pass issuer`)
  if (s.kind === 'instances' && s.passIssuer === null) throw new Error(`Support site ${s.id} is for instances: it needs a pass issuer`)
  if (s.kind === 'instances' && s.allowedOrigins.length > 0) throw new Error(`Support site ${s.id} is for instances: the pass carries the origins, the site has none`)
}

/** The knowledge allowlist (plan §4.1): never the whole brain. */
export type KnowledgeSources = {
  /** The website's published pages. */
  websitePages: boolean
  /** One Drive folder's id, null for none. */
  driveFolderId: string | null
  /** Wiki pages marked "for customers" (by slug). */
  wikiPages: string[]
}

// ── The store ──────────────────────────────────────────────────────────────────────────────────

export type ConversationFilter = { states?: ConversationState[]; tiers?: Tier[]; areas?: string[]; moods?: Mood[]; siteIds?: string[]; limit: number }

/**
 * The module's storage. Postgres (db-store.ts, schema mod_support, migrations/) and in-memory
 * (memory-store.ts, specs) share these semantics; store-contract.ts is the spec both pass.
 * Every write that names a missing row fails loud.
 */
export type SupportStore = {
  // conversations + messages
  conversations(filter: ConversationFilter): Promise<Conversation[]>
  conversation(id: string): Promise<Conversation | null>
  messages(conversationId: string): Promise<Message[]>
  /** Each named conversation's newest message (by time, then insertion), keyed by conversation id; one without messages is absent. */
  lastMessages(conversationIds: readonly string[]): Promise<Map<string, Message>>
  /** The visitor's newest conversation on a site that is not closed (by the hashed visitor session), or null. */
  openConversationOf(siteId: string, visitorSession: string): Promise<Conversation | null>
  /** Inserts a conversation (the visitor surface does; specs seed with it). */
  addConversation(c: Omit<Conversation, 'id'>): Promise<Conversation>
  addMessage(m: NewMessage): Promise<Message>
  /** Marks a visitor message failed (the AI is not ready): the desk shows it with the reason. */
  markMessageFailed(messageId: string, failure: string, at: Date): Promise<void>
  /** Changes state/holder/escalatedAt/closedAt and the latest classification fields. */
  updateConversation(
    id: string,
    patch: Partial<Pick<Conversation, 'state' | 'holderId' | 'escalatedAt' | 'closedAt' | 'area' | 'mood' | 'email' | 'lastMessageAt' | 'emailAskedAt' | 'consentAt'>>,
  ): Promise<Conversation>
  // abuse (plan §4.3)
  /** Refuses a visitor (by the hashed session) on the public endpoints until `until`; a later block extends it. */
  blockVisitor(visitorSession: string, until: Date): Promise<void>
  /** Until when a visitor is refused, or null when they are not (a block that ended counts as none). */
  visitorBlockedUntil(visitorSession: string, now: Date): Promise<Date | null>
  // gaps
  gaps(opts: { open: boolean }): Promise<Gap[]>
  gap(id: string): Promise<Gap | null>
  addGap(g: Omit<Gap, 'id' | 'answeredAt' | 'answeredBy'>): Promise<Gap>
  answerGap(id: string, by: string, at: Date): Promise<Gap>
  // duty
  duty(): Promise<Duty>
  /** Replaces the default person and every weekly slot (overrides stay). */
  setDuty(defaultPersonId: string | null, slots: Omit<DutySlot, 'id'>[]): Promise<Duty>
  addOverride(o: Omit<DutyOverride, 'id'>): Promise<DutyOverride>
  removeOverride(id: string): Promise<boolean>
  // rules, knowledge
  rules(): Promise<Rules>
  setRules(r: Rules): Promise<Rules>
  knowledgeSources(): Promise<KnowledgeSources>
  setKnowledgeSources(k: KnowledgeSources): Promise<KnowledgeSources>
  // sites
  sites(): Promise<Site[]>
  site(id: string): Promise<Site | null>
  addSite(s: Omit<Site, 'id'> & { id: string }): Promise<Site>
  updateSite(id: string, patch: Partial<Pick<Site, 'name' | 'allowedOrigins' | 'passIssuer' | 'style'>>): Promise<Site>
  // members (lifecycle.memberRemoved)
  /**
   * A member left: their duty slots and overrides go, they stop being the default person, chats they
   * held go back to waiting for us, and where their id stays for others (messages they wrote, gaps they
   * answered, overrides they made) it becomes FORMER_MEMBER. Idempotent.
   */
  forgetMember(memberId: string): Promise<void>
}

/** What a former member's id becomes where a row stays for others. */
export const FORMER_MEMBER = 'former-member'

// ── Defaults (plan §1, §3.4, §9) ───────────────────────────────────────────────────────────────

export const DEFAULT_RULES: Rules = {
  areas: [],
  costCapCents: 50,
  retentionMonths: 12,
  bookingPageId: null,
  docsUrl: null,
  pickupMinutes: 5,
  replyFrom: null,
}

/** How long a visitor whose message Clef read as spam/abuse is refused (plan §4.3). */
export const ABUSE_BLOCK_HOURS = 24

export const DEFAULT_KNOWLEDGE: KnowledgeSources = { websitePages: true, driveFolderId: null, wikiPages: [] }

export const DEFAULT_STYLE: Style = {
  accentColor: null,
  backgroundColor: null,
  textColor: null,
  radius: 16,
  position: 'bottom-right',
  launcherIcon: 'chat',
  botName: 'Assistant',
  botAvatarUrl: null,
  greeting: 'Hi! How can we help?',
  suggestedQuestions: [],
}
