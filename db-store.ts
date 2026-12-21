import type postgres from 'postgres'
import { assertOverride, assertSlot } from './duty'
import {
  assertSiteShape,
  ONE_INSTANCES_SITE,
  DEFAULT_KNOWLEDGE,
  DEFAULT_RULES,
  FORMER_MEMBER,
  type Conversation,
  type ConversationFilter,
  type Duty,
  type DutyOverride,
  type DutySlot,
  type Gap,
  type KnowledgeSources,
  type Message,
  type NewMessage,
  type Rules,
  type Site,
  type Style,
  type SupportStore,
  type Weekday,
} from './types'

/**
 * The SupportStore over the module's own tables (migrations/0001_init.sql), on the module role's
 * connection (`ctx.data.db()`: search_path = mod_support). Semantics: types.ts; the shared spec:
 * store-contract.ts. Days travel as `date::text`.
 */

type ConversationRow = {
  id: string
  site_id: string
  visitor_session: string
  tier: Conversation['tier']
  identity: Conversation['identity']
  email: string | null
  company: string | null
  company_name: string | null
  plan: Conversation['plan']
  box: string | null
  state: Conversation['state']
  holder_id: string | null
  area: string | null
  mood: Conversation['mood']
  language: string | null
  started_at: Date
  last_message_at: Date
  escalated_at: Date | null
  closed_at: Date | null
  email_asked_at: Date | null
  consent_at: Date | null
}

const CONVERSATION_COLUMNS = `id::text, site_id, visitor_session, tier, identity, email, company, company_name, plan, box, state, holder_id, area, mood, language,
  started_at, last_message_at, escalated_at, closed_at, email_asked_at, consent_at`

const toConversation = (r: ConversationRow): Conversation => ({
  id: r.id,
  siteId: r.site_id,
  visitorSession: r.visitor_session,
  tier: r.tier,
  identity: r.identity,
  email: r.email,
  company: r.company,
  companyName: r.company_name,
  plan: r.plan,
  box: r.box,
  state: r.state,
  holderId: r.holder_id,
  area: r.area,
  mood: r.mood,
  language: r.language,
  startedAt: r.started_at,
  lastMessageAt: r.last_message_at,
  escalatedAt: r.escalated_at,
  closedAt: r.closed_at,
  emailAskedAt: r.email_asked_at,
  consentAt: r.consent_at,
})

type MessageRow = {
  id: string
  conversation_id: string
  author: Message['author']
  person_id: string | null
  text: string
  sources: Message['sources']
  decision_ids: string[]
  answers: Record<string, string>
  at: Date
  failed_at: Date | null
  failure: string | null
}

const MESSAGE_COLUMNS = 'id::text, conversation_id::text, author, person_id, text, sources, decision_ids, answers, at, failed_at, failure'

const toMessage = (r: MessageRow): Message => ({
  id: r.id,
  conversationId: r.conversation_id,
  author: r.author,
  personId: r.person_id,
  text: r.text,
  sources: r.sources,
  decisionIds: r.decision_ids,
  answers: r.answers,
  at: r.at,
  failedAt: r.failed_at,
  failure: r.failure,
})

type GapRow = { id: string; conversation_id: string; message_id: string; question: string; area: string | null; found_at: Date; answered_at: Date | null; answered_by: string | null }

const toGap = (r: GapRow): Gap => ({
  id: r.id,
  conversationId: r.conversation_id,
  messageId: r.message_id,
  question: r.question,
  area: r.area,
  foundAt: r.found_at,
  answeredAt: r.answered_at,
  answeredBy: r.answered_by,
})

type SiteRow = { id: string; name: string; kind: Site['kind']; allowed_origins: string[]; pass_issuer: string | null; style: Style; created_at: Date }

/** The site columns the code reads (never secret_sealed / secret_rotated_at: erased in 0004, dropped later). */
const SITE_COLUMNS = 'id, name, kind, allowed_origins, pass_issuer, style, created_at'

const toSite = (r: SiteRow): Site => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  allowedOrigins: r.allowed_origins,
  passIssuer: r.pass_issuer,
  style: r.style,
  createdAt: r.created_at,
})

const PATCH_COLUMNS = {
  state: 'state',
  holderId: 'holder_id',
  escalatedAt: 'escalated_at',
  closedAt: 'closed_at',
  area: 'area',
  mood: 'mood',
  email: 'email',
  lastMessageAt: 'last_message_at',
  emailAskedAt: 'email_asked_at',
  consentAt: 'consent_at',
} as const

export class PgSupportStore implements SupportStore {
  constructor(private readonly sql: postgres.Sql) {}

  async conversations(f: ConversationFilter): Promise<Conversation[]> {
    const s = this.sql
    const rows = await s<ConversationRow[]>`
      SELECT ${s.unsafe(CONVERSATION_COLUMNS)} FROM conversation
      WHERE (${f.states?.length ? f.states : null}::text[] IS NULL OR state = ANY(${f.states?.length ? f.states : null}::text[]))
        AND (${f.tiers?.length ? f.tiers : null}::text[] IS NULL OR tier = ANY(${f.tiers?.length ? f.tiers : null}::text[]))
        AND (${f.areas?.length ? f.areas : null}::text[] IS NULL OR area = ANY(${f.areas?.length ? f.areas : null}::text[]))
        AND (${f.moods?.length ? f.moods : null}::text[] IS NULL OR mood = ANY(${f.moods?.length ? f.moods : null}::text[]))
        AND (${f.siteIds?.length ? f.siteIds : null}::text[] IS NULL OR site_id = ANY(${f.siteIds?.length ? f.siteIds : null}::text[]))
      ORDER BY last_message_at DESC, id
      LIMIT ${f.limit}`
    return rows.map(toConversation)
  }

  async conversation(id: string): Promise<Conversation | null> {
    const [r] = await this.sql<ConversationRow[]>`SELECT ${this.sql.unsafe(CONVERSATION_COLUMNS)} FROM conversation WHERE id::text = ${id}`
    return r ? toConversation(r) : null
  }

  async openConversationOf(siteId: string, visitorSession: string): Promise<Conversation | null> {
    const [r] = await this.sql<ConversationRow[]>`
      SELECT ${this.sql.unsafe(CONVERSATION_COLUMNS)} FROM conversation
      WHERE site_id = ${siteId} AND visitor_session = ${visitorSession} AND state <> 'closed'
      ORDER BY started_at DESC, id LIMIT 1`
    return r ? toConversation(r) : null
  }

  async messages(conversationId: string): Promise<Message[]> {
    const rows = await this.sql<MessageRow[]>`
      SELECT ${this.sql.unsafe(MESSAGE_COLUMNS)}
      FROM message WHERE conversation_id::text = ${conversationId} ORDER BY at, seq`
    return rows.map(toMessage)
  }

  async lastMessages(conversationIds: readonly string[]): Promise<Map<string, Message>> {
    if (conversationIds.length === 0) return new Map()
    const rows = await this.sql<MessageRow[]>`
      SELECT DISTINCT ON (message.conversation_id) ${this.sql.unsafe(MESSAGE_COLUMNS)}
      FROM message WHERE message.conversation_id::text = ANY(${[...conversationIds]}::text[])
      ORDER BY message.conversation_id, message.at DESC, message.seq DESC`
    return new Map(rows.map((r) => [r.conversation_id, toMessage(r)]))
  }

  async addConversation(c: Omit<Conversation, 'id'>): Promise<Conversation> {
    const s = this.sql
    const [site] = await s`SELECT 1 FROM site WHERE id = ${c.siteId}`
    if (!site) throw new Error(`No support site ${c.siteId}`)
    const [r] = await s<ConversationRow[]>`
      INSERT INTO conversation (site_id, visitor_session, tier, identity, email, company, company_name, plan, box, state, holder_id, area, mood, language, started_at, last_message_at, escalated_at, closed_at, email_asked_at, consent_at)
      VALUES (${c.siteId}, ${c.visitorSession}, ${c.tier}, ${c.identity === null ? null : s.json(c.identity as unknown as postgres.JSONValue)}, ${c.email}, ${c.company}, ${c.companyName}, ${c.plan}, ${c.box}, ${c.state}, ${c.holderId}, ${c.area}, ${c.mood},
        ${c.language}, ${c.startedAt}, ${c.lastMessageAt}, ${c.escalatedAt}, ${c.closedAt}, ${c.emailAskedAt}, ${c.consentAt})
      RETURNING ${s.unsafe(CONVERSATION_COLUMNS)}`
    return toConversation(r)
  }

  async addMessage(m: NewMessage): Promise<Message> {
    const s = this.sql
    if ((m.author === 'person') !== (m.personId !== null)) throw new Error('A message has a person exactly when a person wrote it')
    const [c] = await s`SELECT 1 FROM conversation WHERE id::text = ${m.conversationId}`
    if (!c) throw new Error(`No support conversation ${m.conversationId}`)
    const [r] = await s<MessageRow[]>`
      INSERT INTO message (conversation_id, author, person_id, text, sources, decision_ids, answers, at)
      VALUES (${m.conversationId}::uuid, ${m.author}, ${m.personId}, ${m.text}, ${s.json(m.sources as unknown as postgres.JSONValue)}, ${m.decisionIds}::text[], ${s.json(m.answers as unknown as postgres.JSONValue)}, ${m.at})
      RETURNING ${s.unsafe(MESSAGE_COLUMNS)}`
    return toMessage(r)
  }

  async markMessageFailed(messageId: string, failure: string, at: Date): Promise<void> {
    const r = await this.sql`UPDATE message SET failed_at = ${at}, failure = ${failure} WHERE id::text = ${messageId} AND author = 'visitor'`
    if (r.count !== 1) throw new Error(`No visitor message ${messageId}`)
  }

  async updateConversation(id: string, patch: Parameters<SupportStore['updateConversation']>[1]): Promise<Conversation> {
    const s = this.sql
    const current = await this.conversation(id)
    if (!current) throw new Error(`No support conversation ${id}`)
    const next = { ...current, ...patch }
    if ((next.state === 'with_person') !== (next.holderId !== null)) throw new Error('A conversation has a holder exactly while a person holds it')
    if ((next.state === 'closed') !== (next.closedAt !== null)) throw new Error('A conversation has closedAt exactly while it is closed')
    const values = Object.fromEntries(Object.entries(PATCH_COLUMNS).map(([key, column]) => [column, next[key as keyof typeof PATCH_COLUMNS]]))
    const [r] = await s<ConversationRow[]>`
      UPDATE conversation SET ${s(values)} WHERE id::text = ${id} RETURNING ${s.unsafe(CONVERSATION_COLUMNS)}`
    return toConversation(r)
  }

  async blockVisitor(visitorSession: string, until: Date): Promise<void> {
    await this.sql`
      INSERT INTO blocked_visitor (visitor_session, until) VALUES (${visitorSession}, ${until})
      ON CONFLICT (visitor_session) DO UPDATE SET until = GREATEST(blocked_visitor.until, EXCLUDED.until)`
  }

  async visitorBlockedUntil(visitorSession: string, now: Date): Promise<Date | null> {
    const [r] = await this.sql<{ until: Date }[]>`SELECT until FROM blocked_visitor WHERE visitor_session = ${visitorSession} AND until > ${now}`
    return r ? r.until : null
  }

  async gaps(opts: { open: boolean }): Promise<Gap[]> {
    const rows = await this.sql<GapRow[]>`
      SELECT id::text, conversation_id::text, message_id::text, question, area, found_at, answered_at, answered_by FROM gap
      WHERE ${!opts.open} OR answered_at IS NULL ORDER BY found_at DESC, id`
    return rows.map(toGap)
  }

  async gap(id: string): Promise<Gap | null> {
    const [r] = await this.sql<GapRow[]>`
      SELECT id::text, conversation_id::text, message_id::text, question, area, found_at, answered_at, answered_by FROM gap WHERE id::text = ${id}`
    return r ? toGap(r) : null
  }

  async addGap(g: Omit<Gap, 'id' | 'answeredAt' | 'answeredBy'>): Promise<Gap> {
    const s = this.sql
    const [m] = await s`SELECT 1 FROM message WHERE id::text = ${g.messageId} AND conversation_id::text = ${g.conversationId}`
    if (!m) throw new Error(`No message ${g.messageId} in conversation ${g.conversationId}`)
    const [r] = await s<GapRow[]>`
      INSERT INTO gap (conversation_id, message_id, question, area, found_at)
      VALUES (${g.conversationId}::uuid, ${g.messageId}::uuid, ${g.question}, ${g.area}, ${g.foundAt})
      RETURNING id::text, conversation_id::text, message_id::text, question, area, found_at, answered_at, answered_by`
    return toGap(r)
  }

  async answerGap(id: string, by: string, at: Date): Promise<Gap> {
    const g = await this.gap(id)
    if (!g) throw new Error(`No knowledge gap ${id}`)
    if (g.answeredAt) throw new Error(`Knowledge gap ${id} is already answered`)
    const [r] = await this.sql<GapRow[]>`
      UPDATE gap SET answered_at = ${at}, answered_by = ${by} WHERE id::text = ${id} AND answered_at IS NULL
      RETURNING id::text, conversation_id::text, message_id::text, question, area, found_at, answered_at, answered_by`
    if (!r) throw new Error(`Knowledge gap ${id} is already answered`)
    return toGap(r)
  }

  async duty(): Promise<Duty> {
    const s = this.sql
    const [rules] = await s<{ default_person_id: string | null }[]>`SELECT default_person_id FROM rules`
    const slots = await s<{ id: string; person_id: string; weekday: number; start_time: string; end_time: string; time_zone: string }[]>`
      SELECT id::text, person_id, weekday, start_time, end_time, time_zone FROM duty_slot ORDER BY weekday, start_time, person_id, id`
    const overrides = await s<{ id: string; person_id: string; from_day: string; to_day: string; time_zone: string; created_by: string; created_at: Date }[]>`
      SELECT id::text, person_id, from_day::text, to_day::text, time_zone, created_by, created_at FROM duty_override ORDER BY from_day, id`
    return {
      defaultPersonId: rules?.default_person_id ?? null,
      slots: slots.map((r) => ({ id: r.id, personId: r.person_id, weekday: r.weekday as Weekday, start: r.start_time, end: r.end_time, timeZone: r.time_zone })),
      overrides: overrides.map((r) => ({ id: r.id, personId: r.person_id, from: r.from_day, to: r.to_day, timeZone: r.time_zone, createdBy: r.created_by, createdAt: r.created_at })),
    }
  }

  async setDuty(defaultPersonId: string | null, slots: Omit<DutySlot, 'id'>[]): Promise<Duty> {
    slots.forEach(assertSlot)
    await this.sql.begin(async (tx) => {
      await this.#ensureRules(tx)
      await tx`UPDATE rules SET default_person_id = ${defaultPersonId}`
      await tx`DELETE FROM duty_slot`
      for (const x of slots)
        await tx`INSERT INTO duty_slot (person_id, weekday, start_time, end_time, time_zone) VALUES (${x.personId}, ${x.weekday}, ${x.start}, ${x.end}, ${x.timeZone})`
    })
    return this.duty()
  }

  async addOverride(o: Omit<DutyOverride, 'id'>): Promise<DutyOverride> {
    assertOverride(o)
    const [r] = await this.sql<{ id: string }[]>`
      INSERT INTO duty_override (person_id, from_day, to_day, time_zone, created_by, created_at)
      VALUES (${o.personId}, ${o.from}::date, ${o.to}::date, ${o.timeZone}, ${o.createdBy}, ${o.createdAt}) RETURNING id::text`
    return { ...o, id: r.id }
  }

  async removeOverride(id: string): Promise<boolean> {
    const rows = await this.sql`DELETE FROM duty_override WHERE id::text = ${id} RETURNING 1`
    return rows.length > 0
  }

  /** The settings row, made with the defaults the first time anything is saved. */
  async #ensureRules(tx: postgres.TransactionSql | postgres.Sql): Promise<void> {
    const d = DEFAULT_RULES
    await tx`
      INSERT INTO rules (id, default_person_id, areas, cost_cap_cents, retention_months, booking_page_id, docs_url, pickup_minutes, reply_from)
      VALUES (true, NULL, ${d.areas}::text[], ${d.costCapCents}, ${d.retentionMonths}, ${d.bookingPageId}, ${d.docsUrl}, ${d.pickupMinutes}, ${d.replyFrom})
      ON CONFLICT (id) DO NOTHING`
  }

  async rules(): Promise<Rules> {
    const [r] = await this.sql<{ areas: string[]; cost_cap_cents: number; retention_months: number; booking_page_id: string | null; docs_url: string | null; pickup_minutes: number; reply_from: string | null }[]>`
      SELECT areas, cost_cap_cents, retention_months, booking_page_id, docs_url, pickup_minutes, reply_from FROM rules`
    if (!r) return structuredClone(DEFAULT_RULES)
    return { areas: r.areas, costCapCents: r.cost_cap_cents, retentionMonths: r.retention_months, bookingPageId: r.booking_page_id, docsUrl: r.docs_url, pickupMinutes: r.pickup_minutes, replyFrom: r.reply_from }
  }

  async setRules(x: Rules): Promise<Rules> {
    await this.sql.begin(async (tx) => {
      await this.#ensureRules(tx)
      await tx`
        UPDATE rules SET areas = ${x.areas}::text[], cost_cap_cents = ${x.costCapCents}, retention_months = ${x.retentionMonths},
          booking_page_id = ${x.bookingPageId}, docs_url = ${x.docsUrl}, pickup_minutes = ${x.pickupMinutes}, reply_from = ${x.replyFrom}`
    })
    return this.rules()
  }

  async knowledgeSources(): Promise<KnowledgeSources> {
    const [r] = await this.sql<{ website_pages: boolean; drive_folder_id: string | null; wiki_pages: string[] }[]>`
      SELECT website_pages, drive_folder_id, wiki_pages FROM knowledge_source`
    if (!r) return structuredClone(DEFAULT_KNOWLEDGE)
    return { websitePages: r.website_pages, driveFolderId: r.drive_folder_id, wikiPages: r.wiki_pages }
  }

  async setKnowledgeSources(k: KnowledgeSources): Promise<KnowledgeSources> {
    await this.sql`
      INSERT INTO knowledge_source (id, website_pages, drive_folder_id, wiki_pages) VALUES (true, ${k.websitePages}, ${k.driveFolderId}, ${k.wikiPages}::text[])
      ON CONFLICT (id) DO UPDATE SET website_pages = EXCLUDED.website_pages, drive_folder_id = EXCLUDED.drive_folder_id, wiki_pages = EXCLUDED.wiki_pages`
    return this.knowledgeSources()
  }

  async sites(): Promise<Site[]> {
    const rows = await this.sql<SiteRow[]>`SELECT ${this.sql.unsafe(SITE_COLUMNS)} FROM site ORDER BY name, id`
    return rows.map(toSite)
  }

  async site(id: string): Promise<Site | null> {
    const [r] = await this.sql<SiteRow[]>`SELECT ${this.sql.unsafe(SITE_COLUMNS)} FROM site WHERE id = ${id}`
    return r ? toSite(r) : null
  }

  async addSite(x: Site): Promise<Site> {
    const s = this.sql
    assertSiteShape(x)
    if (await this.site(x.id)) throw new Error(`Support site ${x.id} already exists`)
    // The partial unique index site_one_instances (0006) holds it against a race too.
    if (x.kind === 'instances' && (await s`SELECT 1 FROM site WHERE kind = 'instances'`).length) throw new Error(ONE_INSTANCES_SITE)
    const [r] = await s<SiteRow[]>`
      INSERT INTO site (id, name, kind, allowed_origins, pass_issuer, style, created_at)
      VALUES (${x.id}, ${x.name}, ${x.kind}, ${x.allowedOrigins}::text[], ${x.passIssuer}, ${s.json(x.style as unknown as postgres.JSONValue)}, ${x.createdAt})
      RETURNING ${s.unsafe(SITE_COLUMNS)}`
    return toSite(r)
  }

  async updateSite(id: string, patch: Partial<Pick<Site, 'name' | 'allowedOrigins' | 'passIssuer' | 'style'>>): Promise<Site> {
    const s = this.sql
    const cur = await this.site(id)
    if (!cur) throw new Error(`No support site ${id}`)
    const next = { ...cur, ...patch }
    assertSiteShape(next)
    const [r] = await s<SiteRow[]>`
      UPDATE site SET name = ${next.name}, allowed_origins = ${next.allowedOrigins}::text[], pass_issuer = ${next.passIssuer},
        style = ${s.json(next.style as unknown as postgres.JSONValue)} WHERE id = ${id}
      RETURNING ${s.unsafe(SITE_COLUMNS)}`
    return toSite(r)
  }

  async forgetMember(memberId: string): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`DELETE FROM duty_slot WHERE person_id = ${memberId}`
      await tx`DELETE FROM duty_override WHERE person_id = ${memberId}`
      await tx`UPDATE duty_override SET created_by = ${FORMER_MEMBER} WHERE created_by = ${memberId}`
      await tx`UPDATE rules SET default_person_id = NULL WHERE default_person_id = ${memberId}`
      await tx`UPDATE conversation SET state = 'waiting', holder_id = NULL WHERE holder_id = ${memberId}`
      await tx`UPDATE message SET person_id = ${FORMER_MEMBER} WHERE person_id = ${memberId}`
      await tx`UPDATE gap SET answered_by = ${FORMER_MEMBER} WHERE answered_by = ${memberId}`
    })
  }
}
