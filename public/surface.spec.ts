import { beforeEach, describe, expect, it, vi } from 'vitest'
import { visitorPrincipal, type PublicSurface } from 'eigen-sdk/official'
import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'
import { createMemoryFeed, type Feed } from '../feed'
import { InMemorySupportStore } from '../memory-store'
import type { VisitorMessageInput } from '../pipeline'
import { instancesSite, site } from '../store-contract'
import type { SupportEvent } from '../types'
import { visitorSessionOf, VISITOR_HEADER } from './identity'
import type { PassKeys } from './pass'
import { ISSUER, passKeyPair, passPayload, signPass } from './pass-fixtures'
import { createSupportPublicSurface, RATE_LIMIT } from './surface'

const NOW = new Date('2026-12-14T10:00:00Z')
const TOKEN = 'a'.repeat(43)
const CLOUD = passKeyPair('k1')
const passKeys: PassKeys = async (issuer, kid) => (issuer === ISSUER && kid === CLOUD.kid ? CLOUD.publicKey : null)
const proPass = () => signPass(passPayload({ plan: 'pro' }), CLOUD.privateKey)
const freePass = () => signPass(passPayload({ plan: 'free', company: 'co_2', companyName: 'Beta' }), CLOUD.privateKey)
const ANNA_AT_ACME = { name: 'Pia', email: 'p@acme.de' }

let store: InMemorySupportStore
let feed: Feed
let pipeline: VisitorMessageInput[]
let emitted: SupportEvent[]
let surface: PublicSurface
let consents: string[]
let brand: { accent: string; background: string; text: string } | null

beforeEach(async () => {
  bindTestReaderLocale('en')
  store = new InMemorySupportStore()
  feed = createMemoryFeed()
  pipeline = []
  emitted = []
  consents = []
  brand = null
  await store.addSite(site('site_1'))
  await store.addSite({ ...instancesSite('site_i'), passIssuer: ISSUER })
  surface = createSupportPublicSurface(async () => ({
    now: () => NOW,
    store,
    emit: async (type) => void emitted.push(type),
    passKeys,
    members: async () => [{ id: 'anna', name: 'Anna', roles: ['member'] }],
    feed,
    onVisitorMessage: async (input) => void pipeline.push(input),
    onConsent: async (conversationId) => void consents.push(conversationId),
    brandColors: async () => brand,
    newVisitorToken: () => TOKEN,
  }))
})

async function call(method: string, pattern: string, opts: { body?: unknown; token?: string | null; site?: string | null; pass?: string; lang?: string; signal?: AbortSignal } = {}) {
  const route = surface.routes.find((r) => r.pattern === pattern)!
  // site null: no ?site= at all (an instance's widget sends only its pass).
  const url = new URL(`https://os.k.de/pub/support${pattern}`)
  if (opts.site !== null) url.searchParams.set('site', opts.site ?? 'site_1')
  if (opts.pass !== undefined) url.searchParams.set('pass', opts.pass)
  if (opts.lang !== undefined) url.searchParams.set('lang', opts.lang)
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
    expect(Object.keys(surface.static ?? {})).toEqual(['widget.js', 'inter-400.woff2', 'inter-500.woff2'])
    const q = (s: string) => ({ url: new URL(`https://os.k.de/pub/support/chat?site=${s}`), params: {}, route: '/chat', request: new Request('https://os.k.de') })
    expect(await surface.allowedOrigins(q('site_1'))).toEqual(['https://k.de'])
    expect(await surface.allowedOrigins(q('nope'))).toEqual([])
  })

  it('an instances site allows exactly the verified pass’s origins, none without a valid pass', async () => {
    const q = (pass: string | null) => {
      const url = new URL('https://os.k.de/pub/support/chat?site=site_i')
      if (pass !== null) url.searchParams.set('pass', pass)
      return { url, params: {}, route: '/chat', request: new Request(url) }
    }
    expect(await surface.allowedOrigins(q(proPass()))).toEqual(['https://acme.eigenenterprise.app'])
    expect(await surface.allowedOrigins(q(null))).toEqual([])
    expect(await surface.allowedOrigins(q(signPass(passPayload(), passKeyPair('k1').privateKey)))).toEqual([])
  })

  it('session: issues a token on first contact; no chat until the first message', async () => {
    const res = await call('POST', '/api/session', { token: null, body: {} })
    expect(res.headers.get(VISITOR_HEADER)).toBe(TOKEN)
    expect(await res.json()).toEqual({ visitorToken: TOKEN, conversation: null, canTalkToPerson: false, messages: [] })
    expect(await store.conversations({ limit: 10 })).toEqual([])
  })

  it('a website message starts an anonymous visitor chat, stored by hash of the token, and runs the pipeline', async () => {
    const res = await call('POST', '/api/messages', { body: { text: 'Hi', language: 'de-DE' } })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.conversation).toMatchObject({ tier: 'visitor', state: 'open', canTalkToPerson: false })
    const [c] = await store.conversations({ limit: 10 })
    expect(c).toMatchObject({ visitorSession: visitorSessionOf(TOKEN), tier: 'visitor', identity: null, company: null, plan: null, email: null, language: 'de-DE' })
    expect(emitted).toEqual(['support.conversation_started'])
    await settle()
    expect(pipeline).toEqual([{ conversationId: c.id, messageId: body.message.id, talkToPerson: false }])
  })

  it('a website chat is anonymous: a person, or a pass, changes nothing', async () => {
    expect((await call('POST', '/api/messages', { body: { text: 'Hi', person: ANNA_AT_ACME } })).status).toBe(400)
    await call('POST', '/api/messages', { pass: proPass(), body: { text: 'Hi' } })
    expect((await store.conversations({ limit: 1 }))[0].tier).toBe('visitor')
  })

  it('an instances site refuses everything without a valid pass (no anonymous chat)', async () => {
    const forged = signPass(passPayload(), passKeyPair('k1').privateKey)
    for (const pass of [undefined, 'garbage', forged]) {
      for (const [method, pattern, body] of [
        ['POST', '/api/session', {}],
        ['POST', '/api/messages', { text: 'Hi' }],
        ['GET', '/api/look', undefined],
        ['GET', '/api/events', undefined],
      ] as const) {
        const res = await call(method, pattern, { site: 'site_i', pass, body })
        expect(res.status, `${pattern} ${pass}`).toBe(403)
        expect((await res.json()).error).toMatch(/needs a valid pass/)
      }
      expect((await call('GET', '/chat', { site: 'site_i', pass })).status).toBe(403)
    }
    expect(await store.conversations({ limit: 10 })).toEqual([])
  })

  it('a pass with no site goes to the one instances site; neither site nor pass is refused', async () => {
    const look = await call('GET', '/api/look', { site: null, pass: proPass() })
    expect(look.status).toBe(200)
    const res = await call('POST', '/api/messages', { site: null, pass: proPass(), body: { text: 'Hi', person: ANNA_AT_ACME } })
    expect(res.status).toBe(201)
    expect((await store.conversations({ limit: 1 }))[0]).toMatchObject({ siteId: 'site_i', tier: 'pro', company: 'co_1' })
    expect((await call('GET', '/chat', { site: null, pass: proPass() })).status).toBe(200)
    const url = new URL('https://os.k.de/pub/support/chat')
    url.searchParams.set('pass', proPass())
    expect(await surface.allowedOrigins({ url, params: {}, route: '/chat', request: new Request(url) })).toEqual(['https://acme.eigenenterprise.app'])
    // Still verified: a forged pass with no site is refused like one with the site.
    expect((await call('GET', '/api/look', { site: null, pass: signPass(passPayload(), passKeyPair('k1').privateKey) })).status).toBe(403)
    const none = await call('GET', '/api/look', { site: null })
    expect(none.status).toBe(404)
    expect((await none.json()).error).toBe('No such site.')
  })

  it('a pass with no site, and no instances site yet: a clear refusal', async () => {
    store = new InMemorySupportStore()
    await store.addSite(site('site_1'))
    for (const [method, pattern, body] of [
      ['POST', '/api/session', {}],
      ['POST', '/api/messages', { text: 'Hi' }],
      ['GET', '/api/look', undefined],
    ] as const) {
      const res = await call(method, pattern, { site: null, pass: proPass(), body })
      expect(res.status, pattern).toBe(404)
      expect((await res.json()).error).toBe('This support instance has no customers channel yet; add one in Support settings.')
    }
    const page = await call('GET', '/chat', { site: null, pass: proPass() })
    expect(page.status).toBe(404)
    expect(await page.text()).toMatch(/no customers channel yet/)
  })

  it('an instances chat with a pro pass is pro, keeps the company and the person as the instance states them', async () => {
    const session = await (await call('POST', '/api/session', { site: 'site_i', pass: proPass(), token: null, body: {} })).json()
    expect(session.canTalkToPerson).toBe(true)
    const res = await call('POST', '/api/messages', { site: 'site_i', pass: proPass(), body: { text: 'Hi', person: ANNA_AT_ACME } })
    expect(res.status).toBe(201)
    const [c] = await store.conversations({ limit: 10 })
    expect(c).toMatchObject({ siteId: 'site_i', tier: 'pro', identity: ANNA_AT_ACME, email: 'p@acme.de', company: 'co_1', companyName: 'Acme', plan: 'pro', box: 'box_1' })
    expect((await call('POST', '/api/person', { site: 'site_i', pass: proPass(), body: {} })).status).toBe(202)
    // The tier is fixed at the start: a later free pass changes nothing.
    await call('POST', '/api/messages', { site: 'site_i', pass: freePass(), body: { text: 'again' } })
    expect((await store.conversation(c.id))!.tier).toBe('pro')
  })

  it('an instances chat with a free pass is a user: AI only, no person', async () => {
    await call('POST', '/api/messages', { site: 'site_i', pass: freePass(), body: { text: 'Hi', person: { name: null, email: null } } })
    const [c] = await store.conversations({ limit: 10 })
    expect(c).toMatchObject({ tier: 'user', identity: { name: null, email: null }, companyName: 'Beta', plan: 'free' })
    expect((await call('POST', '/api/person', { site: 'site_i', pass: freePass(), body: {} })).status).toBe(403)
  })

  it('a pass key fetch that fails throws (loud), never lets the chat in', async () => {
    surface = createSupportPublicSurface(async () => ({
      now: () => NOW, store, emit: async () => {}, members: async () => [], feed,
      passKeys: async () => { throw new Error('cloud down') },
      onVisitorMessage: async () => {}, onConsent: async () => {}, brandColors: async () => null, newVisitorToken: () => TOKEN,
    }))
    await expect(call('POST', '/api/messages', { site: 'site_i', pass: proPass(), body: { text: 'Hi' } })).rejects.toThrow(/cloud down/)
    expect(await store.conversations({ limit: 10 })).toEqual([])
  })

  it('a pipeline failure is logged, not thrown at the visitor', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    surface = createSupportPublicSurface(async () => ({
      now: () => NOW, store, emit: async () => {}, passKeys, members: async () => [], feed,
      onVisitorMessage: async () => { throw new Error('clef down') }, onConsent: async () => {}, brandColors: async () => null, newVisitorToken: () => TOKEN,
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
    const sent = await (await call('POST', '/api/messages', { site: 'site_i', pass: proPass(), token: other, body: { text: 'Help' } })).json()
    expect((await call('POST', '/api/person', { site: 'site_i', pass: proPass(), token: other, body: {} })).status).toBe(202)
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

  it('a customer with a pass is never refused, even with a block stored earlier', async () => {
    await call('POST', '/api/messages', { site: 'site_i', pass: proPass(), body: { text: 'hi', person: ANNA_AT_ACME } })
    const c = (await store.conversations({ limit: 1 }))[0]
    await store.blockVisitor(c.visitorSession, new Date(NOW.getTime() + 3_600_000))
    expect((await call('POST', '/api/session', { site: 'site_i', pass: proPass(), body: {} })).status).toBe(200)
    expect((await call('POST', '/api/messages', { site: 'site_i', pass: proPass(), body: { text: 'again', person: ANNA_AT_ACME } })).status).toBe(201)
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

  it('resume shows the chat as the visitor may see it: names, never ids or Clef’s answers', async () => {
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

  it('events: a page that was not connected gets what it missed first', async () => {
    await call('POST', '/api/messages', { body: { text: 'Hi' } })
    const [c] = await store.conversations({ limit: 1 })
    const [first] = await store.messages(c.id)
    await store.addMessage({ conversationId: c.id, author: 'person', personId: 'anna', text: 'Anna here', sources: [], decisionIds: [], answers: {}, at: new Date(NOW.getTime() + 1000) })
    const route = surface.routes.find((r) => r.pattern === '/api/events')!
    const url = new URL(`https://os.k.de/pub/support/api/events?site=site_1&after=${first.id}`)
    const gone = new AbortController()
    const res = (await route.handlers.GET!({ url, params: {}, request: new Request(url, { headers: { [VISITOR_HEADER]: TOKEN }, signal: gone.signal }), visitor: { visitorToken: TOKEN } } as never)) as Response
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    while (!text.includes('Anna here')) text += (await reader.read()).value
    expect(text).toContain('"authorName":"Anna"')
    expect(text).not.toContain('"text":"Hi"')
    gone.abort()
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

describe('the visitor’s language', () => {
  it('the chat page is told the language of the page around it, also one it has no words in', async () => {
    const page = async (lang: string) => await (await call('GET', '/chat', { lang })).text()
    expect(await page('fr-CA')).toContain('"pageLanguage":"fr-CA"')
    expect(await page('fr-CA')).toContain('<html lang="en">')
    expect(await page('</script>')).toContain('"pageLanguage":"en"')
  })

  it('a chat follows the page when its language changes; a message that names none keeps it', async () => {
    const language = async () => (await store.conversations({ limit: 10 })).map((c) => c.language)
    await call('POST', '/api/messages', { body: { text: 'hi', language: 'en' } })
    await call('POST', '/api/messages', { body: { text: 'hi', language: 'de' } })
    expect(await language()).toEqual(['de'])
    await call('POST', '/api/messages', { body: { text: 'hi' } })
    expect(await language()).toEqual(['de'])
  })

  it('errors read in the chat page’s lang; without one, in the reader’s (their cookie, else the company’s)', async () => {
    expect(await (await call('POST', '/api/email', { lang: 'de-DE', body: { email: 'a@k.de', consent: true } })).json()).toEqual({ error: 'Schreib zuerst eine Nachricht.' })
    expect(await (await call('POST', '/api/email', { lang: 'en', body: { email: 'a@k.de', consent: true } })).json()).toEqual({ error: 'Write a message first.' })
    bindTestReaderLocale('de')
    expect(await (await call('POST', '/api/messages', { site: 'nope', body: { text: 'x' } })).json()).toEqual({ error: 'Diesen Kanal gibt es nicht.' })
    expect(await (await call('GET', '/chat', { site: 'nope' })).text()).toBe('Diesen Kanal gibt es nicht.')
  })
})
