import { beforeEach, describe, expect, it, vi } from 'vitest'
import { visitorPrincipal, type PublicSurface } from 'eigen-sdk/official'
import { createMemoryFeed, type Feed } from '../feed'
import { InMemorySupportStore } from '../memory-store'
import type { VisitorMessageInput } from '../pipeline'
import { site } from '../store-contract'
import type { SupportEvent } from '../types'
import { signIdentity, visitorSessionOf, VISITOR_HEADER } from './identity'
import { createSupportPublicSurface, RATE_LIMIT } from './surface'

const NOW = new Date('2026-12-14T10:00:00Z')
const SECRET = 'the-secret'
const TOKEN = 'a'.repeat(43)
const proToken = () => signIdentity({ userId: 'u1', email: 'p@k.de', name: 'P', tier: 'pro', exp: NOW.getTime() / 1000 + 600 }, SECRET)

let store: InMemorySupportStore
let feed: Feed
let pipeline: VisitorMessageInput[]
let emitted: SupportEvent[]
let surface: PublicSurface
let consents: string[]
let brand: { accent: string; background: string; text: string } | null

beforeEach(async () => {
  store = new InMemorySupportStore()
  feed = createMemoryFeed()
  pipeline = []
  emitted = []
  consents = []
  brand = null
  await store.addSite({ ...site('site_1'), secretSealed: `sealed:${SECRET}` })
  surface = createSupportPublicSurface(async () => ({
    now: () => NOW,
    store,
    emit: async (type) => void emitted.push(type),
    openSecret: async (_id, sealed) => sealed.slice('sealed:'.length),
    members: async () => [{ id: 'anna', name: 'Anna', roles: ['member'] }],
    feed,
    onVisitorMessage: async (input) => void pipeline.push(input),
    onConsent: async (conversationId) => void consents.push(conversationId),
    brandColors: async () => brand,
    newVisitorToken: () => TOKEN,
  }))
})

async function call(method: string, pattern: string, opts: { body?: unknown; token?: string | null; site?: string; signal?: AbortSignal } = {}) {
  const route = surface.routes.find((r) => r.pattern === pattern)!
  const url = new URL(`https://os.k.de/pub/support${pattern}?site=${opts.site ?? 'site_1'}`)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = opts.token === undefined ? TOKEN : opts.token
  if (token) headers[VISITOR_HEADER] = token
  const request = new Request(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: opts.signal })
  return route.handlers[method as 'GET']!({ request, url, params: {}, clientIp: '1.2.3.4', visitor: visitorPrincipal('support', surface.visitorToken(request, url), null) })
}
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('support public surface', () => {
  it('declares sane limits, the widget file, and the site’s own origins (none for an unknown site)', async () => {
    expect(surface.rateLimit).toEqual(RATE_LIMIT)
    expect(Object.keys(surface.static ?? {})).toEqual(['widget.js'])
    const q = (s: string) => ({ url: new URL(`https://os.k.de/pub/support/chat?site=${s}`), params: {}, route: '/chat', request: new Request('https://os.k.de') })
    expect(await surface.allowedOrigins(q('site_1'))).toEqual(['https://k.de'])
    expect(await surface.allowedOrigins(q('nope'))).toEqual([])
  })

  it('session: issues a token on first contact; no chat until the first message', async () => {
    const res = await call('POST', '/api/session', { token: null, body: {} })
    expect(res.headers.get(VISITOR_HEADER)).toBe(TOKEN)
    expect(await res.json()).toEqual({ visitorToken: TOKEN, conversation: null, canTalkToPerson: false, messages: [] })
    expect(await store.conversations({ limit: 10 })).toEqual([])
  })

  it('a message starts the chat (tier from the verified identity), is stored by hash of the token, and runs the pipeline', async () => {
    const res = await call('POST', '/api/messages', { body: { text: 'Hi', identity: proToken(), language: 'de-DE' } })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.conversation).toMatchObject({ tier: 'pro', state: 'open', canTalkToPerson: true })
    const [c] = await store.conversations({ limit: 10 })
    expect(c).toMatchObject({ visitorSession: visitorSessionOf(TOKEN), tier: 'pro', identity: { userId: 'u1' }, email: 'p@k.de', language: 'de-DE' })
    expect(emitted).toEqual(['support.conversation_started'])
    await settle()
    expect(pipeline).toEqual([{ conversationId: c.id, messageId: body.message.id, talkToPerson: false }])
    // The tier stays what it was verified with: a later bad identity changes nothing.
    await call('POST', '/api/messages', { body: { text: 'again', identity: 'forged' } })
    expect((await store.conversation(c.id))!.tier).toBe('pro')
  })

  it('a pipeline failure is logged, not thrown at the visitor', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    surface = createSupportPublicSurface(async () => ({
      now: () => NOW, store, emit: async () => {}, openSecret: async () => SECRET, members: async () => [], feed,
      onVisitorMessage: async () => { throw new Error('jev down') }, onConsent: async () => {}, brandColors: async () => null, newVisitorToken: () => TOKEN,
    }))
    expect((await call('POST', '/api/messages', { body: { text: 'Hi' } })).status).toBe(201)
    await settle()
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/pipeline failed/), expect.any(Error))
    err.mockRestore()
  })

  it('"Talk to a person": 403 for a visitor, runs the pipeline with talkToPerson for pro', async () => {
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    expect((await call('POST', '/api/person', { body: {} })).status).toBe(403)
    const other = 'b'.repeat(43)
    const sent = await (await call('POST', '/api/messages', { token: other, body: { text: 'Help', identity: proToken() } })).json()
    expect((await call('POST', '/api/person', { token: other, body: {} })).status).toBe(202)
    await settle()
    expect(pipeline.at(-1)).toMatchObject({ messageId: sent.message.id, talkToPerson: true })
  })

  it('without a token or site the API refuses; a bad email is a 400; a good one is kept', async () => {
    expect((await call('POST', '/api/messages', { token: null, body: { text: 'x' } })).status).toBe(401)
    expect((await call('POST', '/api/messages', { site: 'nope', body: { text: 'x' } })).status).toBe(404)
    expect((await call('POST', '/api/email', { body: { email: 'a@k.de', consent: true } })).status).toBe(409)
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    expect((await call('POST', '/api/email', { body: { email: 'not an email', consent: true } })).status).toBe(400)
    // Without the consent the page sends from under the consent line: refused.
    expect((await call('POST', '/api/email', { body: { email: 'v@k.de' } })).status).toBe(400)
    expect((await call('POST', '/api/email', { body: { email: 'v@k.de', consent: true } })).status).toBe(200)
    expect((await store.conversations({ limit: 1 }))[0]).toMatchObject({ email: 'v@k.de', consentAt: NOW })
    await settle()
    expect(consents).toHaveLength(1)
  })

  it('a visitor blocked after spam/abuse is refused with a neutral 403 on every endpoint, until the block ends', async () => {
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    const c = (await store.conversations({ limit: 1 }))[0]
    await store.blockVisitor(c.visitorSession, new Date(NOW.getTime() + 3_600_000))
    for (const [method, pattern, body] of [
      ['POST', '/api/session', {}],
      ['POST', '/api/messages', { text: 'again' }],
      ['POST', '/api/person', {}],
      ['POST', '/api/email', { email: 'v@k.de', consent: true }],
      ['GET', '/api/events', undefined],
    ] as const) {
      const res = await call(method, pattern, { body })
      expect(res.status, pattern).toBe(403)
      expect(await res.json()).toEqual({ error: 'This chat is not available right now.' })
    }
  })

  it('resume names who holds the chat and whether an email is still asked for', async () => {
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    const c = (await store.conversations({ limit: 1 }))[0]
    await store.updateConversation(c.id, { state: 'with_person', holderId: 'anna', emailAskedAt: NOW })
    const data = await (await call('POST', '/api/session', { body: {} })).json()
    expect(data.conversation).toMatchObject({ state: 'with_person', personName: 'Anna', emailAsked: true, consented: false })
  })

  it('empty style colours are the active Brand visual set’s; set ones stay', async () => {
    brand = { accent: '#112233', background: '#ffffff', text: '#000000' }
    const site1 = await store.site('site_1')
    await store.updateSite('site_1', { style: { ...site1!.style, accentColor: '#abcdef' } })
    const look = await (await call('GET', '/api/look', { token: null })).json()
    expect(look.accentColor).toBe('#abcdef')
    const html = await (await call('GET', '/chat', { token: null })).text()
    expect(html).toContain('--bg:#ffffff;')
    expect(html).toContain('--fg:#000000;')
  })

  it('resume shows the chat as the visitor may see it: names, never ids or Jev’s answers', async () => {
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    const [c] = await store.conversations({ limit: 1 })
    await store.updateConversation(c.id, { state: 'with_person', holderId: 'anna' })
    await store.addMessage({ conversationId: c.id, author: 'person', personId: 'anna', text: 'Anna here', sources: [], decisionIds: ['d'], answers: { k: 'v' }, at: new Date(NOW.getTime() + 1000) })
    const { messages } = await (await call('POST', '/api/session', { body: {} })).json()
    expect(messages.map((m: { author: string; authorName: string | null }) => [m.author, m.authorName])).toEqual([['visitor', null], ['person', 'Anna']])
    expect(JSON.stringify(messages)).not.toMatch(/anna"|decision|answers/)
  })

  it('events: streams the feed of the visitor’s chat and ends on close', async () => {
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    const [c] = await store.conversations({ limit: 1 })
    const res = await call('GET', '/api/events')
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/)
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    await reader.read() // ": open"
    await feed.publish(c.id, { type: 'person_joined', name: 'Anna' })
    await feed.publish(c.id, { type: 'closed' })
    let text = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      text += value
    }
    expect(text).toContain('event: person_joined\ndata: {"type":"person_joined","name":"Anna"}')
    expect(text).toContain('event: closed')
  })

  it('the chat page is self-contained with a strict CSP and no frame-ancestors of its own', async () => {
    const res = await call('GET', '/chat')
    const html = await res.text()
    expect(res.headers.get('content-type')).toMatch(/text\/html/)
    expect(html).toMatch(/http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;nonce-/)
    expect(html).not.toContain('frame-ancestors')
    expect(html).not.toContain('innerHTML')
  })
})
