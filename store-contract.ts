import { describe, expect, it } from 'vitest'
import { DEFAULT_KNOWLEDGE, DEFAULT_RULES, DEFAULT_STYLE, FORMER_MEMBER, type Conversation, type Site, type SupportStore } from './types'

/**
 * The SupportStore semantics (types.ts), as one spec both implementations pass: in memory
 * (memory-store.spec.ts) and Postgres as the module role (db-store.pg.spec.ts). `fresh()` = empty store.
 */

const AT = new Date('2026-12-14T10:00:00.000Z')
const later = (ms: number) => new Date(AT.getTime() + ms)

export const site = (id: string, name = id): Site => ({
  id,
  name,
  kind: 'website',
  allowedOrigins: ['https://k.de'],
  passIssuer: null,
  style: DEFAULT_STYLE,
  createdAt: AT,
})

export const instancesSite = (id: string, name = id): Site => ({
  ...site(id, name),
  kind: 'instances',
  allowedOrigins: [],
  passIssuer: 'https://cloud.example.com',
})

export const conversation = (siteId: string, over: Partial<Omit<Conversation, 'id'>> = {}): Omit<Conversation, 'id'> => ({
  siteId,
  visitorSession: 'vs-1',
  tier: 'visitor',
  identity: null,
  email: null,
  company: null,
  companyName: null,
  plan: null,
  box: null,
  state: 'open',
  holderId: null,
  area: null,
  mood: null,
  language: 'de',
  startedAt: AT,
  lastMessageAt: AT,
  escalatedAt: null,
  closedAt: null,
  emailAskedAt: null,
  consentAt: null,
  ...over,
})

export function describeSupportStore(name: string, fresh: () => Promise<SupportStore>): void {
  describe(`SupportStore contract: ${name}`, () => {
    it('sites: add, read, list by name, refuse a taken id, update', async () => {
      const s = await fresh()
      await s.addSite(site('s-b', 'Shop'))
      const a = await s.addSite(site('s-a', 'Docs'))
      expect(a).toEqual(site('s-a', 'Docs'))
      expect((await s.sites()).map((x) => x.id)).toEqual(['s-a', 's-b'])
      await expect(s.addSite(site('s-a'))).rejects.toThrow(/already exists/)
      const style = { ...DEFAULT_STYLE, position: 'bottom-left' as const, suggestedQuestions: ['Prices?'] }
      expect(await s.updateSite('s-a', { allowedOrigins: ['https://a.de', 'https://www.a.de'], style })).toMatchObject({ name: 'Docs', allowedOrigins: ['https://a.de', 'https://www.a.de'], style })
      await expect(s.updateSite('nope', { name: 'x' })).rejects.toThrow(/No support site/)
      expect(await s.site('nope')).toBeNull()
    })

    it('sites: an instances site keeps its pass issuer and no origins; a kind\'s fields are enforced', async () => {
      const s = await fresh()
      expect(await s.addSite(instancesSite('s-i', 'Customers'))).toEqual(instancesSite('s-i', 'Customers'))
      expect(await s.updateSite('s-i', { passIssuer: 'https://cloud2.example.com' })).toMatchObject({ kind: 'instances', passIssuer: 'https://cloud2.example.com', allowedOrigins: [] })
      await expect(s.updateSite('s-i', { passIssuer: null })).rejects.toThrow(/needs a pass issuer/)
      await expect(s.updateSite('s-i', { allowedOrigins: ['https://k.de'] })).rejects.toThrow(/the pass carries the origins/)
      await expect(s.addSite({ ...site('s-w'), passIssuer: 'https://cloud.example.com' })).rejects.toThrow(/has no pass issuer/)
      expect(await s.site('s-w')).toBeNull()
    })

    it('sites: at most one instances site; websites as many as wanted', async () => {
      const s = await fresh()
      await s.addSite(instancesSite('s-i'))
      await expect(s.addSite(instancesSite('s-j'))).rejects.toThrow(/only one/)
      expect(await s.site('s-j')).toBeNull()
      await s.addSite(site('s-a'))
      await s.addSite(site('s-b'))
      expect((await s.sites()).map((x) => x.id)).toEqual(['s-a', 's-b', 's-i'])
    })

    it('conversations: filtered by state, tier, area and mood, newest message first, limited', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const c1 = await s.addConversation(conversation('s', { tier: 'pro', identity: { email: 'a@k.de', name: 'A' }, company: 'co_1', companyName: 'Acme', plan: 'pro', box: 'box_1', area: 'billing', mood: 'angry', lastMessageAt: later(1) }))
      const c2 = await s.addConversation(conversation('s', { state: 'waiting', lastMessageAt: later(3) }))
      const c3 = await s.addConversation(conversation('s', { area: 'setup', mood: 'calm', lastMessageAt: later(2) }))
      expect((await s.conversations({ limit: 10 })).map((c) => c.id)).toEqual([c2.id, c3.id, c1.id])
      expect((await s.conversations({ limit: 2 })).map((c) => c.id)).toEqual([c2.id, c3.id])
      expect((await s.conversations({ states: ['waiting'], limit: 10 })).map((c) => c.id)).toEqual([c2.id])
      expect((await s.conversations({ tiers: ['pro'], limit: 10 })).map((c) => c.id)).toEqual([c1.id])
      expect((await s.conversations({ areas: ['setup', 'billing'], limit: 10 })).map((c) => c.id)).toEqual([c3.id, c1.id])
      expect((await s.conversations({ moods: ['angry'], limit: 10 })).map((c) => c.id)).toEqual([c1.id])
      expect(await s.conversation(c1.id)).toEqual(c1)
      expect(c1.identity).toEqual({ email: 'a@k.de', name: 'A' })
      expect(c1).toMatchObject({ company: 'co_1', companyName: 'Acme', plan: 'pro', box: 'box_1' })
      await expect(s.addConversation(conversation('nope'))).rejects.toThrow()
    })

    it('conversations: filtered by site (the desk\'s channel filter)', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      await s.addSite(instancesSite('i'))
      const onSite = await s.addConversation(conversation('s'))
      const onInstances = await s.addConversation(conversation('i', { tier: 'user', identity: { email: null, name: null }, plan: 'free', lastMessageAt: later(1) }))
      expect((await s.conversations({ siteIds: ['i'], limit: 10 })).map((c) => c.id)).toEqual([onInstances.id])
      expect((await s.conversations({ siteIds: ['s'], limit: 10 })).map((c) => c.id)).toEqual([onSite.id])
      expect((await s.conversations({ siteIds: ['s', 'i'], limit: 10 })).map((c) => c.id)).toEqual([onInstances.id, onSite.id])
    })

    it('openConversationOf: the newest not-closed conversation of that session on that site', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      await s.addSite(site('t'))
      expect(await s.openConversationOf('s', 'h1')).toBeNull()
      await s.addConversation(conversation('s', { visitorSession: 'h1', state: 'closed', closedAt: later(1), startedAt: later(9) }))
      const old = await s.addConversation(conversation('s', { visitorSession: 'h1', startedAt: later(1) }))
      const now = await s.addConversation(conversation('s', { visitorSession: 'h1', state: 'waiting', startedAt: later(2) }))
      await s.addConversation(conversation('t', { visitorSession: 'h1', startedAt: later(5) }))
      await s.addConversation(conversation('s', { visitorSession: 'h2', startedAt: later(5) }))
      expect((await s.openConversationOf('s', 'h1'))!.id).toBe(now.id)
      await s.updateConversation(now.id, { state: 'closed', closedAt: later(3) })
      expect((await s.openConversationOf('s', 'h1'))!.id).toBe(old.id)
    })

    it('updateConversation keeps holder ⇔ with_person and closedAt ⇔ closed', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const c = await s.addConversation(conversation('s'))
      expect(await s.updateConversation(c.id, { state: 'with_person', holderId: 'anna' })).toMatchObject({ state: 'with_person', holderId: 'anna' })
      await expect(s.updateConversation(c.id, { state: 'open' })).rejects.toThrow(/holder/)
      expect(await s.updateConversation(c.id, { state: 'closed', holderId: null, closedAt: later(5) })).toMatchObject({ state: 'closed', holderId: null, closedAt: later(5) })
      await expect(s.updateConversation(c.id, { state: 'open' })).rejects.toThrow(/closedAt/)
      await expect(s.updateConversation('00000000-0000-4000-8000-000000000000', { state: 'open' })).rejects.toThrow(/No support conversation/)
    })

    it('messages in order with sources, decision ids and answers; a person message names its person', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const c = await s.addConversation(conversation('s'))
      const sources = [{ kind: 'wiki' as const, ref: 'refunds', title: 'Refunds', url: null }]
      await s.addMessage({ conversationId: c.id, author: 'bot', personId: null, text: 'Hi', sources, decisionIds: ['d1'], answers: { 'support.answerable': 'yes' }, at: later(2) })
      await s.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'Refund?', sources: [], decisionIds: [], answers: {}, at: later(1) })
      const ms = await s.messages(c.id)
      expect(ms.map((m) => m.text)).toEqual(['Refund?', 'Hi'])
      expect(ms[1]).toMatchObject({ sources, decisionIds: ['d1'], answers: { 'support.answerable': 'yes' } })
      await expect(s.addMessage({ conversationId: c.id, author: 'person', personId: null, text: 'x', sources: [], decisionIds: [], answers: {}, at: AT })).rejects.toThrow(/person/)
    })

    it('each conversation’s newest message, by time; a conversation without messages is absent', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const a = await s.addConversation(conversation('s'))
      const b = await s.addConversation(conversation('s'))
      const quiet = await s.addConversation(conversation('s'))
      await s.addMessage({ conversationId: a.id, author: 'visitor', personId: null, text: 'later', sources: [], decisionIds: [], answers: {}, at: later(2) })
      await s.addMessage({ conversationId: a.id, author: 'bot', personId: null, text: 'earlier', sources: [], decisionIds: [], answers: {}, at: later(1) })
      await s.addMessage({ conversationId: b.id, author: 'visitor', personId: null, text: 'first', sources: [], decisionIds: [], answers: {}, at: AT })
      await s.addMessage({ conversationId: b.id, author: 'bot', personId: null, text: 'same time, added after', sources: [], decisionIds: [], answers: {}, at: AT })
      const last = await s.lastMessages([a.id, b.id, quiet.id])
      expect(last.get(a.id)?.text).toBe('later')
      expect(last.get(b.id)?.text).toBe('same time, added after')
      expect(last.has(quiet.id)).toBe(false)
      expect((await s.lastMessages([])).size).toBe(0)
    })

    it('a visitor message is marked failed with its reason (the AI was not ready); a new message is not failed', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const c = await s.addConversation(conversation('s'))
      const m = await s.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'Hi', sources: [], decisionIds: [], answers: {}, at: AT })
      expect(m).toMatchObject({ failedAt: null, failure: null })
      await s.markMessageFailed(m.id, 'decision: no decision model', later(1))
      expect((await s.messages(c.id))[0]).toMatchObject({ failedAt: later(1), failure: 'decision: no decision model' })
      const bot = await s.addMessage({ conversationId: c.id, author: 'bot', personId: null, text: 'x', sources: [], decisionIds: [], answers: {}, at: AT })
      await expect(s.markMessageFailed(bot.id, 'x', AT)).rejects.toThrow(/visitor message/)
    })

    it('messages with the same time keep the order they were added in (one pipeline run: booking link, then the email ask)', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const c = await s.addConversation(conversation('s'))
      for (const text of ['first', 'second', 'third', 'fourth'])
        await s.addMessage({ conversationId: c.id, author: 'bot', personId: null, text, sources: [], decisionIds: [], answers: {}, at: AT })
      expect((await s.messages(c.id)).map((m) => m.text)).toEqual(['first', 'second', 'third', 'fourth'])
    })

    it('gaps: open first by newest, answered once, refused for a foreign message', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      const c = await s.addConversation(conversation('s'))
      const other = await s.addConversation(conversation('s'))
      const m = await s.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'Do you do SSO?', sources: [], decisionIds: [], answers: {}, at: AT })
      const g1 = await s.addGap({ conversationId: c.id, messageId: m.id, question: 'Do you do SSO?', area: 'setup', foundAt: AT })
      const g2 = await s.addGap({ conversationId: c.id, messageId: m.id, question: 'SAML?', area: null, foundAt: later(1) })
      expect((await s.gaps({ open: true })).map((g) => g.id)).toEqual([g2.id, g1.id])
      expect(await s.answerGap(g1.id, 'anna', later(9))).toMatchObject({ answeredAt: later(9), answeredBy: 'anna' })
      await expect(s.answerGap(g1.id, 'anna', later(10))).rejects.toThrow(/already answered/)
      expect((await s.gaps({ open: true })).map((g) => g.id)).toEqual([g2.id])
      expect((await s.gaps({ open: false })).length).toBe(2)
      await expect(s.addGap({ conversationId: other.id, messageId: m.id, question: 'x', area: null, foundAt: AT })).rejects.toThrow(/No message/)
    })

    it('duty: setDuty replaces the default and every slot; overrides are added and removed apart', async () => {
      const s = await fresh()
      expect(await s.duty()).toEqual({ defaultPersonId: null, slots: [], overrides: [] })
      await s.setDuty('owner', [{ personId: 'anna', weekday: 1, start: '09:00', end: '13:00', timeZone: 'Europe/Berlin' }])
      const d = await s.setDuty('owner2', [
        { personId: 'ben', weekday: 2, start: '13:00', end: '24:00', timeZone: 'Europe/Berlin' },
        { personId: 'anna', weekday: 2, start: '09:00', end: '13:00', timeZone: 'Europe/Berlin' },
      ])
      expect(d.defaultPersonId).toBe('owner2')
      expect(d.slots.map((x) => [x.personId, x.weekday, x.start, x.end])).toEqual([
        ['anna', 2, '09:00', '13:00'],
        ['ben', 2, '13:00', '24:00'],
      ])
      const o = await s.addOverride({ personId: 'ben', from: '2026-12-14', to: '2026-12-15', timeZone: 'Europe/Berlin', createdBy: 'ben', createdAt: AT })
      expect((await s.duty()).overrides).toEqual([o])
      await s.setDuty('owner2', [])
      expect((await s.duty()).overrides).toEqual([o])
      expect(await s.removeOverride(o.id)).toBe(true)
      expect(await s.removeOverride(o.id)).toBe(false)
      await expect(s.setDuty(null, [{ personId: 'a', weekday: 1, start: '10:00', end: '09:00', timeZone: 'Europe/Berlin' }])).rejects.toThrow(/before its end/)
      await expect(s.addOverride({ personId: 'a', from: '2026-12-15', to: '2026-12-14', timeZone: 'Europe/Berlin', createdBy: 'a', createdAt: AT })).rejects.toThrow(/after its to/)
    })

    it('rules and knowledge sources: defaults until saved, then what was saved; setDuty keeps the rules', async () => {
      const s = await fresh()
      expect(await s.rules()).toEqual(DEFAULT_RULES)
      expect(await s.knowledgeSources()).toEqual(DEFAULT_KNOWLEDGE)
      const rules = { areas: ['billing', 'setup'], costCapCents: 20, retentionMonths: 6, bookingPageId: 'bp-1', docsUrl: 'https://k.de/docs', pickupMinutes: 3, replyFrom: 'help@k.de' }
      expect(await s.setRules(rules)).toEqual(rules)
      await s.setDuty('owner', [])
      expect(await s.rules()).toEqual(rules)
      const k = { websitePages: false, driveFolderId: 'f-1', wikiPages: ['pricing', 'faq'] }
      expect(await s.setKnowledgeSources(k)).toEqual(k)
      expect(await s.knowledgeSources()).toEqual(k)
    })

    it('blocked visitors: refused until the block ends; a later block extends it, an earlier one never shortens it', async () => {
      const s = await fresh()
      const hour = 3_600_000
      expect(await s.visitorBlockedUntil('v1', AT)).toBeNull()
      await s.blockVisitor('v1', new Date(AT.getTime() + 24 * hour))
      expect(await s.visitorBlockedUntil('v1', AT)).toEqual(new Date(AT.getTime() + 24 * hour))
      await s.blockVisitor('v1', new Date(AT.getTime() + hour))
      expect(await s.visitorBlockedUntil('v1', AT)).toEqual(new Date(AT.getTime() + 24 * hour))
      expect(await s.visitorBlockedUntil('v1', new Date(AT.getTime() + 24 * hour))).toBeNull()
      expect(await s.visitorBlockedUntil('v2', AT)).toBeNull()
    })

    it('forgetMember: their duty goes, held chats wait for us again, their id stays only as former-member; twice is fine', async () => {
      const s = await fresh()
      await s.addSite(site('s'))
      await s.setDuty('anna', [
        { personId: 'anna', weekday: 1, start: '09:00', end: '13:00', timeZone: 'Europe/Berlin' },
        { personId: 'ben', weekday: 1, start: '13:00', end: '17:00', timeZone: 'Europe/Berlin' },
      ])
      await s.addOverride({ personId: 'anna', from: '2026-12-14', to: '2026-12-14', timeZone: 'Europe/Berlin', createdBy: 'anna', createdAt: AT })
      const forBen = await s.addOverride({ personId: 'ben', from: '2026-12-15', to: '2026-12-15', timeZone: 'Europe/Berlin', createdBy: 'anna', createdAt: AT })
      const c = await s.addConversation(conversation('s', { state: 'with_person', holderId: 'anna' }))
      const m = await s.addMessage({ conversationId: c.id, author: 'person', personId: 'anna', text: 'Hi', sources: [], decisionIds: [], answers: {}, at: AT })
      const g = await s.addGap({ conversationId: c.id, messageId: m.id, question: 'q', area: null, foundAt: AT })
      await s.answerGap(g.id, 'anna', AT)
      await s.forgetMember('anna')
      await s.forgetMember('anna')
      const d = await s.duty()
      expect(d.defaultPersonId).toBeNull()
      expect(d.slots.map((x) => x.personId)).toEqual(['ben'])
      expect(d.overrides).toEqual([{ ...forBen, createdBy: FORMER_MEMBER }])
      expect(await s.conversation(c.id)).toMatchObject({ state: 'waiting', holderId: null })
      expect((await s.messages(c.id))[0].personId).toBe(FORMER_MEMBER)
      expect((await s.gap(g.id))!.answeredBy).toBe(FORMER_MEMBER)
    })
  })
}
