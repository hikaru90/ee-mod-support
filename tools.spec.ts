import { beforeEach, describe, expect, it } from 'vitest'
import { toolErrorCode, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { bindTestHost, bindTestReaderLocale, memoryAiReadiness } from 'eigen-sdk/official/test-kernel'
import { supportManifest } from './manifest'
import { InMemorySupportStore } from './memory-store'
import { conversation, instancesSite, site } from './store-contract'
import { createMemoryFeed, type VisitorEvent } from './feed'
import { createSupportTools, originOf, type SupportDeps } from './tools'
import { SUPPORT_TOOL_NAMES, type SupportEvent } from './types'

const NOW = new Date('2026-12-14T09:30:00Z') // Monday 10:30 Berlin
const ANNA: ToolContext = { principal: { id: 'anna', kind: 'human', roles: ['member'] }, requestId: 'r' }
const BEN: ToolContext = { principal: { id: 'ben', kind: 'human', roles: ['member'] }, requestId: 'r' }
const ADA: ToolContext = { principal: { id: 'ada', kind: 'human', roles: ['admin'] }, requestId: 'r' }
const AGENT: ToolContext = { principal: { id: 'agent-1', kind: 'agent', roles: ['admin'] }, requestId: 'r' }

let store: InMemorySupportStore
let emitted: Array<{ type: SupportEvent; payload: Record<string, unknown> }>
let filed: Array<{ by: string; input: unknown }>
let tools: Map<string, ToolDescriptor>
let n: number
let fed: Array<{ conversationId: string; event: VisitorEvent }>
let mails: Array<{ by: string; mail: unknown }>
let knowledgeChanges: number
let browsed: Array<{ by: string; folderId: string | null }>
let aiBroken: Partial<Record<'decision' | 'chat' | 'embedding', string>>

// Refusals are the host's KernelError: the SDK test kernel binds that host (toolRefusal needs it).
bindTestHost()

beforeEach(() => {
  bindTestReaderLocale('en')
  store = new InMemorySupportStore()
  emitted = []
  filed = []
  n = 0
  fed = []
  mails = []
  aiBroken = {}
  knowledgeChanges = 0
  browsed = []
  const feed = createMemoryFeed()
  const deps: SupportDeps = {
    now: () => NOW,
    store,
    emit: async (type, payload) => void emitted.push({ type, payload }),
    newSiteId: () => `site-${++n}`,
    members: async () => [
      { id: 'anna', name: 'Anna', roles: ['member'] },
      { id: 'ben', name: 'Ben', roles: ['member'] },
      { id: 'ada', name: 'Ada', roles: ['admin'] },
    ],
    feed: { publish: async (conversationId, event) => void fed.push({ conversationId, event }), subscribe: feed.subscribe },
    fileDeskAnswer: async (ctx, input) => {
      filed.push({ by: ctx.principal.id, input })
      return { id: 'desk-1' }
    },
    driveFolders: async (ctx, folderId) => {
      browsed.push({ by: ctx.principal.id, folderId })
      return { folder: null, path: [], folders: [{ id: 'f1', name: 'Customer answers' }] }
    },
    ownerOpensFolder: async (id) => id !== 'private-of-ben',
    senders: async () => [{ address: 'help@k.de', displayName: 'K Support', isDefault: false }],
    sendMail: async (ctx, mail) => void mails.push({ by: ctx.principal.id, mail }),
    aiReadiness: () => memoryAiReadiness(aiBroken).check(['decision', 'chat', 'embedding']),
    knowledgeChanged: async () => void knowledgeChanges++,
    installOrigin: async () => 'https://os.k.de',
  }
  tools = new Map(createSupportTools(async () => deps).map((t) => [t.name, t]))
})

const run = (name: string, ctx: ToolContext, input: unknown) => tools.get(name)!.handler(ctx, input) as Promise<any> // eslint-disable-line @typescript-eslint/no-explicit-any
const refused = async (p: Promise<unknown>, code: string, message?: RegExp) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, 'expected a refusal').not.toBeNull()
  expect(toolErrorCode(err)).toBe(code)
  if (message) expect((err as Error).message).toMatch(message)
}

async function seeded(over: Parameters<typeof conversation>[1] = {}) {
  await store.addSite(site('s'))
  return store.addConversation(conversation('s', over))
}

describe('the tool list', () => {
  it('is exactly the manifest’s, each support.*, every write with an activity line and an approval risk', () => {
    expect([...tools.keys()].sort()).toEqual([...SUPPORT_TOOL_NAMES].sort())
    expect(supportManifest.tools.sort()).toEqual([...SUPPORT_TOOL_NAMES].sort())
    for (const t of tools.values()) {
      expect(t.module).toBe('support')
      if (t.auditClass !== 'read') {
        expect(t.activity, t.name).toBeTypeOf('function')
        expect(t.approvalRisk, t.name).toBeDefined()
      }
    }
  })
})

describe('the desk', () => {
  it('lists all but closed by default, filters, and names holders', async () => {
    const c = await seeded({ state: 'with_person', holderId: 'anna', tier: 'pro', identity: { email: null, name: null } })
    await store.addConversation(conversation('s', { state: 'closed', closedAt: NOW }))
    const out = await run('support.conversations_list', ANNA, {})
    expect(out.conversations.map((x: { id: string }) => x.id)).toEqual([c.id])
    expect(out.people).toEqual({ anna: 'Anna' })
    expect((await run('support.conversations_list', ANNA, { states: ['closed'] })).conversations).toHaveLength(1)
    expect((await run('support.conversations_list', ANNA, { tiers: ['visitor'] })).conversations).toHaveLength(0)
  })

  it('filters by site (channel) and shows the company and plan of a customer chat', async () => {
    const web = await seeded()
    await store.addSite(instancesSite('i'))
    const customer = await store.addConversation(
      conversation('i', { tier: 'pro', identity: { email: 'p@acme.de', name: 'Pia' }, company: 'co_1', companyName: 'Acme', plan: 'pro', box: 'box_1' }),
    )
    const onI = (await run('support.conversations_list', ANNA, { siteIds: ['i'] })).conversations
    expect(onI.map((x: { id: string }) => x.id)).toEqual([customer.id])
    expect(onI[0]).toMatchObject({ companyName: 'Acme', plan: 'pro', company: 'co_1', box: 'box_1', identity: null, visitorIdentity: { name: 'Pia', email: 'p@acme.de' } })
    expect((await run('support.conversations_list', ANNA, { siteIds: ['s'] })).conversations.map((x: { id: string }) => x.id)).toEqual([web.id])
  })

  it('take over → reply → hand back → close, with events', async () => {
    const c = await seeded({ state: 'waiting', escalatedAt: NOW })
    expect((await run('support.take_over', ANNA, { conversationId: c.id })).conversation).toMatchObject({ state: 'with_person', holderId: 'anna' })
    expect(emitted).toEqual([{ type: 'support.taken_over', payload: { conversationId: c.id, personId: 'anna', tier: 'visitor' } }])
    // Taking over again is a no-op for the holder, refused for anyone else.
    await run('support.take_over', ANNA, { conversationId: c.id })
    expect(emitted).toHaveLength(1)
    await refused(run('support.take_over', BEN, { conversationId: c.id }), 'data_conflict', /Someone else holds/)

    const { message } = await run('support.reply', ANNA, { conversationId: c.id, text: 'Hi, Anna here.' })
    expect(message).toMatchObject({ author: 'person', personId: 'anna', text: 'Hi, Anna here.' })
    await refused(run('support.reply', BEN, { conversationId: c.id, text: 'me too' }), 'data_conflict', /Take the chat over first/)

    await refused(run('support.hand_back', BEN, { conversationId: c.id }), 'permission_denied')
    expect((await run('support.hand_back', ANNA, { conversationId: c.id })).conversation).toMatchObject({ state: 'open', holderId: null })
    await refused(run('support.hand_back', ANNA, { conversationId: c.id }), 'data_conflict', /Nobody holds/)

    expect((await run('support.close', BEN, { conversationId: c.id })).conversation).toMatchObject({ state: 'closed', closedAt: NOW.toISOString() })
    expect(emitted.at(-1)).toEqual({ type: 'support.closed', payload: { conversationId: c.id, by: 'ben', tier: 'visitor' } })
    await refused(run('support.close', BEN, { conversationId: c.id }), 'data_conflict', /closed already/)
    await refused(run('support.take_over', ANNA, { conversationId: c.id }), 'data_conflict', /closed/)
    // The visitor saw each step live (feed.ts), once.
    expect(fed.map((f) => [f.conversationId, f.event.type])).toEqual([
      [c.id, 'person_joined'],
      [c.id, 'message'],
      [c.id, 'person_left'],
      [c.id, 'closed'],
    ])
    expect(fed[0].event).toEqual({ type: 'person_joined', name: 'Anna' })
    expect(fed[1].event).toEqual({ type: 'message', id: message.id, author: 'person', authorName: 'Anna', text: 'Hi, Anna here.', sources: [], at: NOW.toISOString() })
  })

  it('only a person takes over or replies; an admin may hand back or close someone else’s', async () => {
    const c = await seeded()
    await refused(run('support.take_over', AGENT, { conversationId: c.id }), 'permission_denied', /Only a person/)
    await run('support.take_over', ANNA, { conversationId: c.id })
    await refused(run('support.close', BEN, { conversationId: c.id }), 'permission_denied')
    expect((await run('support.hand_back', ADA, { conversationId: c.id })).conversation.state).toBe('open')
  })

  it('conversation_get: messages, gaps and names; an unknown id is not found', async () => {
    const c = await seeded()
    const m = await store.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'SSO?', sources: [], decisionIds: ['d1'], answers: { 'support.message_intent': 'question' }, at: NOW })
    await store.addGap({ conversationId: c.id, messageId: m.id, question: 'SSO?', area: 'setup', foundAt: NOW })
    const out = await run('support.conversation_get', ANNA, { conversationId: c.id })
    expect(out.messages).toEqual([expect.objectContaining({ text: 'SSO?', decisionIds: ['d1'], answers: { 'support.message_intent': 'question' } })])
    expect(out.gaps).toEqual([expect.objectContaining({ question: 'SSO?', answeredAt: null })])
    await refused(run('support.conversation_get', ANNA, { conversationId: 'nope' }), 'data_not_found')
  })

  it('file_answer saves a desk answer as the caller and marks the gap answered, once', async () => {
    const c = await seeded()
    const m = await store.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'SSO?', sources: [], decisionIds: [], answers: {}, at: NOW })
    const g = await store.addGap({ conversationId: c.id, messageId: m.id, question: 'SSO?', area: 'setup', foundAt: NOW })
    const input = { question: 'Do you do SSO?', answer: 'Yes, SAML on Pro.', gapId: g.id }
    const out = await run('support.file_answer', ANNA, input)
    expect(filed).toEqual([{ by: 'anna', input: { question: 'Do you do SSO?', answer: 'Yes, SAML on Pro.', gapId: g.id } }])
    expect(out).toMatchObject({ filed: { id: 'desk-1' }, gap: { id: g.id, answeredBy: 'anna', answeredAt: NOW.toISOString() } })
    await refused(run('support.file_answer', ANNA, input), 'data_conflict', /answered already/)
    expect(filed).toHaveLength(1)
    expect((await run('support.gaps_list', ANNA, {})).areas).toEqual([])
  })

  it('gaps_list groups open gaps by area, the unsorted ones last', async () => {
    const c = await seeded()
    const m = await store.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'x', sources: [], decisionIds: [], answers: {}, at: NOW })
    await store.addGap({ conversationId: c.id, messageId: m.id, question: 'q1', area: null, foundAt: NOW })
    await store.addGap({ conversationId: c.id, messageId: m.id, question: 'q2', area: 'setup', foundAt: NOW })
    await store.addGap({ conversationId: c.id, messageId: m.id, question: 'q3', area: 'billing', foundAt: NOW })
    const { areas } = await run('support.gaps_list', ANNA, {})
    expect(areas.map((a: { area: string | null }) => a.area)).toEqual(['billing', 'setup', null])
  })
})

describe('duty', () => {
  const week = [1, 2, 3, 4, 5].map((weekday) => ({ personId: 'anna', weekday, start: '09:00', end: '13:00', timeZone: 'Europe/Berlin' }))

  it('admins set it; who_is_on_duty reads it; members cover for themselves', async () => {
    expect(tools.get('support.duty_set')!.permission.roles).toEqual(['admin'])
    await run('support.duty_set', ADA, { defaultPersonId: 'ada', slots: week })
    expect(await run('support.who_is_on_duty', BEN, {})).toEqual({
      onDuty: { personId: 'anna', via: 'slot', until: '2026-12-14T12:00:00.000Z' },
      fallback: 'ada',
      nextAt: null,
      people: { anna: 'Anna', ada: 'Ada' },
    })
    const { added } = await run('support.duty_override', BEN, { add: { from: '2026-12-14', to: '2026-12-14', timeZone: 'Europe/Berlin' } })
    expect(added).toMatchObject({ personId: 'ben', createdBy: 'ben' })
    expect((await run('support.who_is_on_duty', BEN, {})).onDuty).toMatchObject({ personId: 'ben', via: 'override' })
    await refused(run('support.duty_override', ANNA, { remove: added.id }), 'permission_denied')
    await refused(run('support.duty_override', ANNA, { add: { personId: 'ben', from: '2026-12-14', to: '2026-12-14', timeZone: 'Europe/Berlin' } }), 'permission_denied')
    expect(await run('support.duty_override', BEN, { remove: added.id })).toEqual({ removed: added.id })
    expect((await run('support.who_is_on_duty', BEN, { at: '2026-12-14T18:00:00Z' })).nextAt).toBe('2026-12-15T08:00:00.000Z')
  })

  it('refuses non-members, bad slots and bad zones as invalid input', async () => {
    await refused(run('support.duty_set', ADA, { defaultPersonId: 'zoe', slots: [] }), 'invalid_input', /Not a member.*zoe/)
    await refused(run('support.duty_set', ADA, { defaultPersonId: null, slots: [{ ...week[0], start: '14:00' }] }), 'invalid_input', /before its end/)
    await refused(run('support.duty_set', ADA, { defaultPersonId: null, slots: [{ ...week[0], timeZone: 'Berlin' }] }), 'invalid_input', /time zone/)
    await refused(run('support.duty_override', ADA, { add: { from: '2026-12-15', to: '2026-12-14', timeZone: 'Europe/Berlin' } }), 'invalid_input', /after its to/)
  })
})

describe('sites', () => {
  it('create a website: normalises origins, no secret anywhere', async () => {
    const out = await run('support.site_create', ADA, { name: 'Shop', allowedOrigins: ['https://k.de/', 'https://k.de', 'http://localhost:5173'] })
    expect(out).toEqual({ site: expect.objectContaining({ id: 'site-1', name: 'Shop', kind: 'website', passIssuer: null, allowedOrigins: ['https://k.de', 'http://localhost:5173'] }) })
    expect(JSON.stringify(await run('support.sites_list', ANNA, {}))).not.toMatch(/secret/i)
    // The line to install comes from the tool, so the agent and the CLI can hand it out like the page.
    expect((await run('support.sites_list', ANNA, {})).sites[0].installLine).toBe('<script src="https://os.k.de/pub/support/static/widget.js" data-site="site-1" async></script>')
    await refused(run('support.site_create', ADA, { name: 'Shop', passIssuer: 'https://cloud.k.de' }), 'invalid_input', /no pass issuer/)
  })

  it('create an instances site: a validated https pass issuer, no origins', async () => {
    const out = await run('support.site_create', ADA, { name: 'eigenEnterprise customers', kind: 'instances', passIssuer: 'https://Cloud.eigenenterprise.app/' })
    expect(out.site).toMatchObject({ kind: 'instances', passIssuer: 'https://cloud.eigenenterprise.app', allowedOrigins: [] })
    await refused(run('support.site_create', ADA, { name: 'X', kind: 'instances' }), 'invalid_input', /needs passIssuer/)
    await refused(run('support.site_create', ADA, { name: 'X', kind: 'instances', passIssuer: 'http://cloud.k.de' }), 'invalid_input', /https origin/)
    await refused(run('support.site_create', ADA, { name: 'X', kind: 'instances', passIssuer: 'https://cloud.k.de/api' }), 'invalid_input', /more than an origin/)
    await refused(run('support.site_create', ADA, { name: 'X', kind: 'instances', passIssuer: 'https://cloud.k.de', allowedOrigins: ['https://k.de'] }), 'invalid_input', /no allowed origins/)
    // The kind decides what an update may change.
    await refused(run('support.site_update', ADA, { siteId: out.site.id, allowedOrigins: ['https://k.de'] }), 'invalid_input', /no allowed origins/)
    expect((await run('support.site_update', ADA, { siteId: out.site.id, passIssuer: 'https://cloud2.k.de' })).site.passIssuer).toBe('https://cloud2.k.de')
    const web = await run('support.site_create', ADA, { name: 'Shop', allowedOrigins: [] })
    await refused(run('support.site_update', ADA, { siteId: web.site.id, passIssuer: 'https://cloud.k.de' }), 'invalid_input', /no pass issuer/)
  })

  it('create an instances site: at most one (a pass with no site id goes to it)', async () => {
    await run('support.site_create', ADA, { name: 'eigenEnterprise customers', kind: 'instances', passIssuer: 'https://cloud.eigenenterprise.app' })
    await refused(run('support.site_create', ADA, { name: 'Again', kind: 'instances', passIssuer: 'https://cloud.k.de' }), 'invalid_input', /only one/)
    expect((await run('support.site_create', ADA, { name: 'Shop', allowedOrigins: [] })).site.kind).toBe('website')
  })

  it('the agent reaches every site tool like a person (no UI-only actions)', async () => {
    expect((await run('support.site_create', AGENT, { name: 'Docs', allowedOrigins: [] })).site.kind).toBe('website')
  })

  it('update replaces origins; style_set merges and validates', async () => {
    const { site: s } = await run('support.site_create', ADA, { name: 'Shop', allowedOrigins: ['https://k.de'] })
    await refused(run('support.site_update', ADA, { siteId: s.id, allowedOrigins: ['http://k.de'] }), 'invalid_input', /https/)
    await refused(run('support.site_update', ADA, { siteId: s.id, allowedOrigins: ['https://k.de/shop'] }), 'invalid_input', /more than an origin/)
    expect((await run('support.site_update', ADA, { siteId: s.id, allowedOrigins: ['https://shop.k.de'] })).site.allowedOrigins).toEqual(['https://shop.k.de'])
    const { style } = await run('support.style_set', ADA, { siteId: s.id, style: { position: 'bottom-left', accentColor: '#112233' } })
    expect(style).toMatchObject({ position: 'bottom-left', accentColor: '#112233', botName: 'Assistant' })
    expect((await run('support.style_get', ANNA, { siteId: s.id })).style).toEqual(style)
    await expect(run('support.style_set', ADA, { siteId: s.id, style: { accentColor: 'red' } })).rejects.toThrow()
  })
})

describe('AI readiness (plan/phase-support-channels.md §9)', () => {
  it('support.ai_readiness: every member reads whether decision, chat and embedding resolve', async () => {
    expect(await run('support.ai_readiness', ANNA, {})).toEqual({ ready: true, problems: [] })
    aiBroken = { decision: 'Your AI provider has no decision model.', embedding: 'No embedding model is configured.' }
    expect(await run('support.ai_readiness', ANNA, {})).toEqual({
      ready: false,
      problems: [
        { slot: 'decision', message: 'Your AI provider has no decision model.' },
        { slot: 'embedding', message: 'No embedding model is configured.' },
      ],
    })
  })

  it('no site is added while the AI is not ready: refused with every problem and the way to fix it', async () => {
    aiBroken = { decision: 'Your AI provider has no decision model.' }
    await refused(run('support.site_create', ADA, { name: 'Shop', allowedOrigins: ['https://k.de'] }), 'not_configured', /decision: Your AI provider has no decision model\..*Settings → AI/)
    await refused(run('support.site_create', ADA, { name: 'C', kind: 'instances', passIssuer: 'https://cloud.k.de' }), 'not_configured', /no decision model/)
    expect(await store.sites()).toEqual([])
  })

  it('a desk message carries its failure (the AI was not ready) to support.conversation_get', async () => {
    const c = await seeded()
    const m = await store.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'Hi', sources: [], decisionIds: [], answers: {}, at: NOW })
    await store.markMessageFailed(m.id, 'decision: no decision model', NOW)
    const out = await run('support.conversation_get', ANNA, { conversationId: c.id })
    expect(out.messages[0]).toMatchObject({ failedAt: NOW.toISOString(), failure: 'decision: no decision model' })
  })
})

describe('rules and knowledge', () => {
  it('rules: defaults, partial set, at least two areas, tiers read-only', async () => {
    const r = await run('support.rules_get', ANNA, {})
    expect(r).toMatchObject({ retentionMonths: 12, pickupMinutes: 5, tiers: { visitor: { reachesPerson: false }, user: { reachesPerson: false }, pro: { reachesPerson: true } } })
    await refused(run('support.rules_set', ADA, { areas: ['billing'] }), 'invalid_input', /at least two/)
    expect(await run('support.rules_set', ADA, { areas: ['billing', 'setup'], pickupMinutes: 3 })).toMatchObject({ areas: ['billing', 'setup'], pickupMinutes: 3, retentionMonths: 12 })
    expect(tools.get('support.rules_set')!.permission.roles).toEqual(['admin'])
    await expect(run('support.rules_set', ADA, { tiers: {} })).rejects.toThrow()
  })

  it('knowledge sources: replace the allowlist, de-duplicated', async () => {
    expect(await run('support.knowledge_sources_set', ADA, { websitePages: false, driveFolderId: 'f1', wikiPages: ['faq', 'faq', 'pricing'] })).toEqual({
      websitePages: false,
      driveFolderId: 'f1',
      wikiPages: ['faq', 'pricing'],
    })
    expect(knowledgeChanges).toBe(1)
  })

  it('a folder the owner cannot open is refused, and nothing changes', async () => {
    await refused(run('support.knowledge_sources_set', ADA, { websitePages: false, driveFolderId: 'private-of-ben', wikiPages: [] }), 'invalid_input', /owner can’t open/)
    expect((await run('support.knowledge_sources_get', ADA, {})).driveFolderId).toBeNull()
    expect(knowledgeChanges).toBe(0)
  })

  it('drive_folders: browses as the person asking, from the top by default, admins only', async () => {
    expect(await run('support.drive_folders', ADA, {})).toEqual({ folder: null, path: [], folders: [{ id: 'f1', name: 'Customer answers' }] })
    await run('support.drive_folders', ADA, { folderId: 'f1' })
    expect(browsed).toEqual([{ by: 'ada', folderId: null }, { by: 'ada', folderId: 'f1' }])
    expect(tools.get('support.drive_folders')!.permission.roles).toEqual(['admin'])
  })
})

describe('originOf', () => {
  it('keeps scheme + host (+ port) only', () => {
    expect(originOf('https://Example.com/')).toBe('https://example.com')
    expect(originOf('https://k.de:8443')).toBe('https://k.de:8443')
    expect(() => originOf('k.de')).toThrow(/not an origin/)
    expect(() => originOf('https://k.de/?x=1')).toThrow(/more than an origin/)
  })
})

describe('reply by email (plan §3.3)', () => {
  it('answers a waiting chat to the visitor’s email from the rules’ sender, stores it as the person’s and shows it in the chat', async () => {
    await run('support.rules_set', ADA, { replyFrom: 'help@k.de' })
    const c = await seeded({ state: 'waiting', email: 'kim@example.org', language: 'de' })
    const out = await run('support.reply_by_email', ANNA, { conversationId: c.id, text: 'Wir schauen es uns an.' })
    expect(out).toMatchObject({ sentTo: 'kim@example.org', from: 'help@k.de', message: { author: 'person', personId: 'anna', text: 'Wir schauen es uns an.' } })
    expect(mails).toEqual([{ by: 'anna', mail: expect.objectContaining({ to: 'kim@example.org', from: 'help@k.de', replyTo: 'help@k.de', subject: expect.stringMatching(/^Dein Chat mit /) }) }])
    expect(fed.at(-1)?.event).toMatchObject({ type: 'message', author: 'person', authorName: 'Anna' })
  })

  it('refused without a sender, without an email, or for a chat that is closed or someone else’s; nothing is stored', async () => {
    const c = await seeded({ state: 'waiting', email: 'kim@example.org' })
    await refused(run('support.reply_by_email', ANNA, { conversationId: c.id, text: 'x' }), 'invalid_input', /sender/)
    await run('support.rules_set', ADA, { replyFrom: 'help@k.de' })
    const noMail = await store.addConversation(conversation('s', { state: 'waiting', email: null }))
    await refused(run('support.reply_by_email', ANNA, { conversationId: noMail.id, text: 'x' }), 'data_conflict', /no email/)
    for (const over of [{ state: 'closed' as const }, { state: 'with_person' as const, holderId: 'ben' }]) {
      const other = await store.addConversation(conversation('s', { ...over, email: 'kim@example.org' }))
      await refused(run('support.reply_by_email', ANNA, { conversationId: other.id, text: 'x' }), 'data_conflict')
    }
    expect(mails).toEqual([])
    expect(await store.messages(c.id)).toEqual([])
  })

  it('a visitor who left their email and went away can be written to while the AI still answers, or while you hold the chat', async () => {
    await store.addSite(site('s'))
    await run('support.rules_set', ADA, { replyFrom: 'help@k.de' })
    for (const over of [{ state: 'open' as const }, { state: 'with_person' as const, holderId: 'anna' }]) {
      const c = await store.addConversation(conversation('s', { ...over, email: 'kim@example.org' }))
      expect(await run('support.reply_by_email', ANNA, { conversationId: c.id, text: 'Hi' })).toMatchObject({ sentTo: 'kim@example.org' })
    }
  })
})

describe('rules: the reply sender is picked from what exists; booking pages are no part of Support', () => {
  it('the sender must be one of the Email module’s; a booking page is refused', async () => {
    await refused(run('support.booking_pages', ADA, {}), 'data_not_found', /separate from Support/)
    expect(await run('support.reply_senders', ADA, {})).toEqual({ senders: [{ address: 'help@k.de', displayName: 'K Support', isDefault: false }] })
    await refused(run('support.rules_set', ADA, { bookingPageId: 'bp' }), 'invalid_input', /separate from Support/)
    expect(await run('support.rules_set', ADA, { bookingPageId: null })).toMatchObject({ bookingPageId: null })
    expect(await run('support.rules_get', ADA, {})).not.toHaveProperty('bookingPageId')
    await refused(run('support.rules_set', ADA, { replyFrom: 'other@k.de' }), 'invalid_input', /senders/)
    expect(await run('support.rules_set', ADA, { replyFrom: 'help@k.de' })).toMatchObject({ replyFrom: 'help@k.de' })
  })
})

describe('the removed per-site secret (0.2.1, contract-compatible)', () => {
  it('site_secret_reveal and site_secret_rotate stay registered and refuse, in the caller’s language, changing nothing', async () => {
    await store.addSite(site('s'))
    const before = JSON.stringify(await store.sites())
    for (const name of ['support.site_secret_reveal', 'support.site_secret_rotate']) {
      await refused(run(name, ADA, { siteId: 's' }), 'data_not_found', /no secret any more.*kind instances/)
      bindTestReaderLocale('en', { people: { ada: 'de' } })
      await refused(run(name, ADA, { siteId: 's' }), 'data_not_found', /kein Geheimnis mehr/)
      bindTestReaderLocale('en')
    }
    expect(JSON.stringify(await store.sites())).toBe(before)
    expect(emitted).toEqual([])
  })

  it('identity keeps its old place, always null; the instance’s stated person is visitorIdentity', async () => {
    await seeded({ state: 'with_person', holderId: 'anna', tier: 'pro', identity: { email: 'p@acme.de', name: 'Pia' } })
    const { conversations } = await run('support.conversations_list', ANNA, {})
    expect(conversations[0]).toMatchObject({ identity: null, visitorIdentity: { email: 'p@acme.de', name: 'Pia' } })
    const closed = await run('support.close', ANNA, { conversationId: conversations[0].id })
    expect(closed.conversation).toMatchObject({ identity: null, visitorIdentity: { name: 'Pia' } })
  })
})

describe('refusals in the reader’s language', () => {
  it('a person reads their own language; an agent reads the company’s', async () => {
    bindTestReaderLocale('en', { people: { anna: 'de' }, company: 'de' })
    await refused(run('support.close', ANNA, { conversationId: 'nope' }), 'data_not_found', /Kein Support-Chat nope/)
    await refused(run('support.take_over', AGENT, { conversationId: 'nope' }), 'permission_denied', /Nur ein Mensch/)
    await refused(run('support.duty_set', ADA, { defaultPersonId: null, slots: [{ weekday: 1, start: '14:00', end: '09:00', timeZone: 'Europe/Berlin', personId: 'anna' }] }), 'invalid_input', /must be before its end/)
    bindTestReaderLocale('en', { people: { ada: 'de' } })
    await refused(run('support.duty_set', ADA, { defaultPersonId: null, slots: [{ weekday: 1, start: '14:00', end: '09:00', timeZone: 'Europe/Berlin', personId: 'anna' }] }), 'invalid_input', /muss vor seinem Ende/)
  })
})
