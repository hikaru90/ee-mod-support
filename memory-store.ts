import { randomUUID } from 'node:crypto'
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
  type SupportStore,
} from './types'

/** The SupportStore in memory (specs). Same semantics as db-store.ts; store-contract.ts holds both to them. */
export class InMemorySupportStore implements SupportStore {
  #conversations = new Map<string, Conversation>()
  #messages: Message[] = []
  #gaps = new Map<string, Gap>()
  #defaultPerson: string | null = null
  #slots: DutySlot[] = []
  #overrides: DutyOverride[] = []
  #rules: Rules | null = null
  #knowledge: KnowledgeSources | null = null
  #sites = new Map<string, Site>()
  #blocked = new Map<string, Date>()

  async conversations(f: ConversationFilter): Promise<Conversation[]> {
    return [...this.#conversations.values()]
      .filter(
        (c) =>
          (!f.states?.length || f.states.includes(c.state)) &&
          (!f.tiers?.length || f.tiers.includes(c.tier)) &&
          (!f.areas?.length || (c.area !== null && f.areas.includes(c.area))) &&
          (!f.moods?.length || (c.mood !== null && f.moods.includes(c.mood))) &&
          (!f.siteIds?.length || f.siteIds.includes(c.siteId)),
      )
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, f.limit)
      .map((c) => structuredClone(c))
  }

  async conversation(id: string): Promise<Conversation | null> {
    const c = this.#conversations.get(id)
    return c ? structuredClone(c) : null
  }

  async openConversationOf(siteId: string, visitorSession: string): Promise<Conversation | null> {
    const hit = [...this.#conversations.values()]
      .filter((c) => c.siteId === siteId && c.visitorSession === visitorSession && c.state !== 'closed')
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]
    return hit ? structuredClone(hit) : null
  }

  async lastMessages(conversationIds: readonly string[]): Promise<Map<string, Message>> {
    const out = new Map<string, Message>()
    for (const id of conversationIds) {
      const ms = await this.messages(id)
      if (ms.length) out.set(id, ms[ms.length - 1])
    }
    return out
  }

  async messages(conversationId: string): Promise<Message[]> {
    return this.#messages
      .filter((m) => m.conversationId === conversationId)
      // Stable sort: messages with the same time stay in insertion order (the DB's seq).
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((m) => structuredClone(m))
  }

  async addConversation(c: Omit<Conversation, 'id'>): Promise<Conversation> {
    if (!this.#sites.has(c.siteId)) throw new Error(`No support site ${c.siteId}`)
    const row = { ...structuredClone(c), id: randomUUID() }
    this.#conversations.set(row.id, row)
    return structuredClone(row)
  }

  async addMessage(m: NewMessage): Promise<Message> {
    if (!this.#conversations.has(m.conversationId)) throw new Error(`No support conversation ${m.conversationId}`)
    if ((m.author === 'person') !== (m.personId !== null)) throw new Error('A message has a person exactly when a person wrote it')
    const row: Message = { ...structuredClone(m), id: randomUUID(), failedAt: null, failure: null }
    this.#messages.push(row)
    return structuredClone(row)
  }

  async markMessageFailed(messageId: string, failure: string, at: Date): Promise<void> {
    const m = this.#messages.find((x) => x.id === messageId && x.author === 'visitor')
    if (!m) throw new Error(`No visitor message ${messageId}`)
    m.failedAt = at
    m.failure = failure
  }

  async updateConversation(id: string, patch: Parameters<SupportStore['updateConversation']>[1]): Promise<Conversation> {
    const c = this.#conversations.get(id)
    if (!c) throw new Error(`No support conversation ${id}`)
    const next = { ...c, ...structuredClone(patch) }
    if ((next.state === 'with_person') !== (next.holderId !== null)) throw new Error('A conversation has a holder exactly while a person holds it')
    if ((next.state === 'closed') !== (next.closedAt !== null)) throw new Error('A conversation has closedAt exactly while it is closed')
    this.#conversations.set(id, next)
    return structuredClone(next)
  }

  async blockVisitor(visitorSession: string, until: Date): Promise<void> {
    const was = this.#blocked.get(visitorSession)
    this.#blocked.set(visitorSession, new Date(Math.max(was?.getTime() ?? 0, until.getTime())))
  }

  async visitorBlockedUntil(visitorSession: string, now: Date): Promise<Date | null> {
    const until = this.#blocked.get(visitorSession)
    return until && until.getTime() > now.getTime() ? new Date(until) : null
  }

  async gaps(opts: { open: boolean }): Promise<Gap[]> {
    return [...this.#gaps.values()]
      .filter((g) => (opts.open ? g.answeredAt === null : true))
      .sort((a, b) => b.foundAt.getTime() - a.foundAt.getTime() || a.id.localeCompare(b.id))
      .map((g) => structuredClone(g))
  }

  async gap(id: string): Promise<Gap | null> {
    const g = this.#gaps.get(id)
    return g ? structuredClone(g) : null
  }

  async addGap(g: Omit<Gap, 'id' | 'answeredAt' | 'answeredBy'>): Promise<Gap> {
    if (!this.#conversations.has(g.conversationId)) throw new Error(`No support conversation ${g.conversationId}`)
    if (!this.#messages.some((m) => m.id === g.messageId && m.conversationId === g.conversationId)) throw new Error(`No message ${g.messageId} in conversation ${g.conversationId}`)
    const row: Gap = { ...structuredClone(g), id: randomUUID(), answeredAt: null, answeredBy: null }
    this.#gaps.set(row.id, row)
    return structuredClone(row)
  }

  async answerGap(id: string, by: string, at: Date): Promise<Gap> {
    const g = this.#gaps.get(id)
    if (!g) throw new Error(`No knowledge gap ${id}`)
    if (g.answeredAt) throw new Error(`Knowledge gap ${id} is already answered`)
    const next = { ...g, answeredAt: at, answeredBy: by }
    this.#gaps.set(id, next)
    return structuredClone(next)
  }

  async duty(): Promise<Duty> {
    return structuredClone({ defaultPersonId: this.#defaultPerson, slots: this.#sortedSlots(), overrides: this.#sortedOverrides() })
  }

  #sortedSlots(): DutySlot[] {
    return [...this.#slots].sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start) || a.personId.localeCompare(b.personId) || a.id.localeCompare(b.id))
  }

  #sortedOverrides(): DutyOverride[] {
    return [...this.#overrides].sort((a, b) => a.from.localeCompare(b.from) || a.id.localeCompare(b.id))
  }

  async setDuty(defaultPersonId: string | null, slots: Omit<DutySlot, 'id'>[]): Promise<Duty> {
    slots.forEach(assertSlot)
    this.#defaultPerson = defaultPersonId
    this.#slots = slots.map((s) => ({ ...s, id: randomUUID() }))
    return this.duty()
  }

  async addOverride(o: Omit<DutyOverride, 'id'>): Promise<DutyOverride> {
    assertOverride(o)
    const row = { ...structuredClone(o), id: randomUUID() }
    this.#overrides.push(row)
    return structuredClone(row)
  }

  async removeOverride(id: string): Promise<boolean> {
    const before = this.#overrides.length
    this.#overrides = this.#overrides.filter((o) => o.id !== id)
    return this.#overrides.length < before
  }

  async rules(): Promise<Rules> {
    return structuredClone(this.#rules ?? DEFAULT_RULES)
  }

  async setRules(r: Rules): Promise<Rules> {
    this.#rules = structuredClone(r)
    return this.rules()
  }

  async knowledgeSources(): Promise<KnowledgeSources> {
    return structuredClone(this.#knowledge ?? DEFAULT_KNOWLEDGE)
  }

  async setKnowledgeSources(k: KnowledgeSources): Promise<KnowledgeSources> {
    this.#knowledge = structuredClone(k)
    return this.knowledgeSources()
  }

  async sites(): Promise<Site[]> {
    return [...this.#sites.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).map((s) => structuredClone(s))
  }

  async site(id: string): Promise<Site | null> {
    const s = this.#sites.get(id)
    return s ? structuredClone(s) : null
  }

  async addSite(s: Site): Promise<Site> {
    assertSiteShape(s)
    if (this.#sites.has(s.id)) throw new Error(`Support site ${s.id} already exists`)
    if (s.kind === 'instances' && [...this.#sites.values()].some((x) => x.kind === 'instances')) throw new Error(ONE_INSTANCES_SITE)
    this.#sites.set(s.id, structuredClone(s))
    return structuredClone(s)
  }

  async updateSite(id: string, patch: Partial<Pick<Site, 'name' | 'allowedOrigins' | 'passIssuer' | 'style'>>): Promise<Site> {
    const s = this.#sites.get(id)
    if (!s) throw new Error(`No support site ${id}`)
    const next = { ...s, ...structuredClone(patch) }
    assertSiteShape(next)
    this.#sites.set(id, next)
    return structuredClone(next)
  }

  async forgetMember(memberId: string): Promise<void> {
    this.#slots = this.#slots.filter((s) => s.personId !== memberId)
    this.#overrides = this.#overrides.filter((o) => o.personId !== memberId).map((o) => (o.createdBy === memberId ? { ...o, createdBy: FORMER_MEMBER } : o))
    if (this.#defaultPerson === memberId) this.#defaultPerson = null
    for (const [id, c] of this.#conversations) if (c.holderId === memberId) this.#conversations.set(id, { ...c, state: 'waiting', holderId: null })
    this.#messages = this.#messages.map((m) => (m.personId === memberId ? { ...m, personId: FORMER_MEMBER } : m))
    for (const [id, g] of this.#gaps) if (g.answeredBy === memberId) this.#gaps.set(id, { ...g, answeredBy: FORMER_MEMBER })
  }
}
