import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { definePublicSurface, readerLocale, sseResponse, type Locale, type ModuleMember, type PublicRequestEvent, type PublicSurface } from 'eigen-sdk/official'
import { serverMessages, type ServerMessageKey, type ServerParams } from '../server-messages'
import { reachesPerson } from '../escalation'
import type { Feed, VisitorEvent } from '../feed'
import type { OnVisitorMessage } from '../pipeline'
import type { BrandColors } from '../pipeline/live'
import type { Conversation, Message, Site, SupportEvent, SupportStore } from '../types'
import { renderChatPage } from './chat-page'
import { readVisitorToken, visitorSessionOf, VISITOR_HEADER } from './identity'
import { visitorLocale } from './messages'
import { tierOfPlan, verifyPass, type PassKeys, type SupportPass } from './pass'

/**
 * Support's public visitor surface (plan/phase-support.md §3.1, §7), under `/pub/support/…`:
 *
 *   (every route takes `?site=…`, or `?pass=…` alone for the instances site)
 *   GET  /chat?site=…&lang=…        the chat page the widget frames (self-contained, no core shell)
 *   GET  /api/look?site=…           the launcher's look (the widget on the company's page reads it)
 *   POST /api/session?site=…        start/resume: issues the visitor token on first contact, returns the open chat
 *   POST /api/messages?site=…       a visitor message: stored, then the answering pipeline runs (not awaited)
 *   POST /api/person?site=…         "Talk to a person": pro only, 403 otherwise
 *   POST /api/email?site=…          the visitor leaves an email, after the consent line (consent: true)
 *   GET  /api/events?site=…&after=… server-sent events of the open chat (feed.ts); first the messages after the one named
 *   GET  /static/widget.js          the loader (client/widget.js)
 *
 * The visitor is data, never a principal with rights: nothing here reaches a registry tool. The
 * visitor token travels in the `x-ee-visitor` header (the page streams events with fetch, not
 * EventSource, so the token never sits in a URL); the store keeps only its hash.
 *
 * Two kinds of site (plan/phase-support-channels.md):
 *  - `website`: the site's allowed origins may frame the page and call the API; every chat is tier
 *    `visitor` (AI only). Nothing a visitor sends changes that.
 *  - `instances`: at most one. An instance's widget names no site: a request with `?pass=` and no `?site=`
 *    goes to it (none → 404 "no customers channel yet"). Every request carries `?pass=` (the Cloud-signed pass, pass.ts), verified against the
 *    site's pass issuer; without a valid one nothing is served (no anonymous chat). The pass's `origins`
 *    are the origins allowed to frame and call (the SDK host takes exact origins only, so this is the
 *    gate, tighter than any `https:`). Tier from the pass's plan: pro → `pro`, free → `user`. The
 *    person's name and email come from the instance with the first message, unsigned, and are kept as such.
 *
 * The tier is fixed when the conversation starts, never later. A website visitor whose messages Clef read
 * as spam/abuse twice is refused (403, neutral) for ABUSE_BLOCK_HOURS (plan §4.3); a customer never is.
 */

export type VisitorDeps = {
  now: () => Date
  store: SupportStore
  emit: (type: SupportEvent, payload: Record<string, unknown>) => Promise<void>
  /** Cloud's pass keys by issuer and kid (pass.ts cachedPassKeys). */
  passKeys: PassKeys
  members: () => Promise<ModuleMember[]>
  feed: Feed
  onVisitorMessage: OnVisitorMessage
  /** The visitor gave their email after the consent line: their contact is made (pipeline, plan §2.4). */
  onConsent: (conversationId: string) => Promise<void>
  /** The active Brand visual set's colours, for a site whose style leaves them empty; null for none. */
  brandColors: () => Promise<BrandColors | null>
  newVisitorToken: () => string
}

/** Per IP 60/min (a whole office behind one address chats fine), per visitor 20/min (a person types slower). */
export const RATE_LIMIT = { perIp: { limit: 60, windowSeconds: 60 }, perVisitor: { limit: 20, windowSeconds: 60 } }
const MAX_TEXT = 4000
const SSE_PING_MS = 25_000

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } })
/** What a visitor is refused, before it is written in their language. */
type Problem = { problem: true; status: number; key: ServerMessageKey; params: ServerParams; why?: { key: ServerMessageKey; params: ServerParams } }
const problem = (status: number, key: ServerMessageKey, params: ServerParams = {}): Problem => ({ problem: true, status, key, params })
const isProblem = (v: unknown): v is Problem => typeof v === 'object' && v !== null && (v as Problem).problem === true
const answer = (p: Problem, locale: Locale) => json(p.status, { error: serverMessages.t(p.key, locale, p.params) })
const fail = (status: number, key: ServerMessageKey, locale: Locale, params: ServerParams = {}) => answer(problem(status, key, params), locale)

/**
 * The visitor's language: the chat page's `lang` (the widget passes the page's or browser's language,
 * and the page passes it on to every API call), else the reader's (their language cookie, else the company's).
 */
const visitorLanguage = async (event: { url: URL; request: Request }): Promise<Locale> => {
  const lang = event.url.searchParams.get('lang')
  return lang ? visitorLocale(lang) : readerLocale({ request: event.request })
}

const siteParam = (url: URL) => url.searchParams.get('site')

async function readBody<T>(request: Request, schema: z.ZodType<T>, locale: Locale): Promise<T | Response> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return fail(400, 'pub_not_json', locale)
  }
  const parsed = schema.safeParse(raw)
  return parsed.success ? parsed.data : fail(400, 'pub_bad_body', locale, { fields: [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))].join(', ') })
}

const sessionBody = z.object({}).strict()
/** The signed-in person as the instance states it (instances sites only; unsigned, shown as such). */
const personField = z.object({ name: z.string().trim().min(1).max(200).nullable(), email: z.email().max(320).nullable() }).strict()
const messageBody = z
  .object({ text: z.string().trim().min(1).max(MAX_TEXT), language: z.string().max(35).nullable().optional(), person: personField.optional() })
  .strict()
// consent: the page sends it only from the form under the consent line (plan §2.4).
const emailBody = z.object({ email: z.string().trim().max(320).pipe(z.email()), consent: z.literal(true) }).strict()
const passParam = (url: URL) => url.searchParams.get('pass')
const LANG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/

/** What the visitor sees of a message: never a person's id, Clef's answers or decision ids. */
function visitorMessageWire(m: Message, names: Record<string, string>) {
  return {
    id: m.id,
    author: m.author,
    authorName: m.author === 'person' && m.personId ? (names[m.personId] ?? null) : null,
    text: m.text,
    sources: m.sources.filter((s) => s.url !== null).map((s) => ({ title: s.title, url: s.url as string })),
    at: m.at.toISOString(),
  }
}

/**
 * What the visitor's page needs of their chat, also on resume: the state, whether the bot asked for an
 * email still missing (the form with the consent line shows), and who holds it (the "<name> joined" note).
 */
const conversationView = (c: Conversation, names: Record<string, string> = {}) => ({
  state: c.state,
  tier: c.tier,
  email: c.email,
  canTalkToPerson: reachesPerson(c.tier) && c.state !== 'closed',
  emailAsked: c.emailAskedAt !== null && c.email === null,
  consented: c.consentAt !== null,
  personName: c.state === 'with_person' && c.holderId ? (names[c.holderId] ?? null) : null,
})

/** The site's colours: its own where set, else the active Brand visual set's (resolved per request, so a brand change shows at once). */
async function lookOf(d: VisitorDeps, site: Site): Promise<Site> {
  const s = site.style
  // The customers channel lives inside other companies' apps: neutral like the app, never our brand's colours.
  if (site.kind === 'instances') return site
  if (s.accentColor && s.backgroundColor && s.textColor) return site
  const brand = await d.brandColors()
  if (!brand) return site
  return { ...site, style: { ...s, accentColor: s.accentColor ?? brand.accent, backgroundColor: s.backgroundColor ?? brand.background, textColor: s.textColor ?? brand.text } }
}

export function createSupportPublicSurface(deps: () => Promise<VisitorDeps>): PublicSurface {
  /**
   * The site a request names; a pass with no site goes to the one `instances` site (an instance's widget
   * carries no site id). A Response when there is none: a request with neither site nor pass is refused.
   */
  async function siteOf(url: URL): Promise<Site | Problem> {
    const id = siteParam(url)
    if (id) {
      const site = id.length > 100 ? null : await (await deps()).store.site(id)
      return site ?? problem(404, 'pub_no_site')
    }
    if (!passParam(url)) return problem(404, 'pub_no_site')
    const site = (await (await deps()).store.sites()).find((s) => s.kind === 'instances')
    return site ?? problem(404, 'pub_no_customers_channel')
  }

  /** An instances site's pass from `?pass=`, verified; null on a website. A Response when it doesn't verify. */
  async function passFor(d: VisitorDeps, site: Site, url: URL): Promise<SupportPass | null | Problem> {
    if (site.kind === 'website') return null
    if (!site.passIssuer) throw new Error(`support: instances site ${site.id} has no pass issuer`)
    const check = await verifyPass(passParam(url), site.passIssuer, d.passKeys, d.now())
    return check.ok ? check.pass : { ...problem(403, 'pub_needs_pass'), why: check.why }
  }

  /** The site, pass and visitor every API call needs; a Response when one is missing or the visitor is refused. */
  async function visitorCall(event: PublicRequestEvent): Promise<{ d: VisitorDeps; site: Site; token: string; pass: SupportPass | null; locale: Locale } | Response> {
    const locale = await visitorLanguage(event)
    const site = await siteOf(event.url)
    if (isProblem(site)) return refuse(site, locale)
    const d = await deps()
    const pass = await passFor(d, site, event.url)
    if (isProblem(pass)) return refuse(pass, locale)
    const token = event.visitor.visitorToken
    if (!token) return fail(401, 'pub_start_session', locale)
    if (!pass && (await refused(d, token))) return fail(403, 'pub_unavailable', locale)
    return { d, site, token, pass, locale }
  }

  /** A refusal in the visitor's language; a pass refusal says why in the same language. */
  function refuse(p: Problem, locale: Locale): Response {
    return p.why ? fail(p.status, p.key, locale, { reason: serverMessages.t(p.why.key, locale, p.why.params) }) : answer(p, locale)
  }

  /** Whether the visitor is refused after spam/abuse (stored, plan §4.3). */
  const refused = async (d: VisitorDeps, token: string) => (await d.store.visitorBlockedUntil(visitorSessionOf(token), d.now())) !== null

  async function namesOf(d: VisitorDeps, messages: Message[], c: Conversation | null = null): Promise<Record<string, string>> {
    if (!messages.some((m) => m.author === 'person') && !(c?.state === 'with_person' && c.holderId)) return {}
    return Object.fromEntries((await d.members()).map((m) => [m.id, m.name]))
  }

  /** A website chat is always `visitor`; an instances chat's tier is its pass's plan. */
  const tierFor = (pass: SupportPass | null) => (pass ? tierOfPlan(pass.plan) : 'visitor')

  /** Who may frame the page and call the API: a website's own origins; an instances site's verified pass's (none without one). */
  async function originsFor(url: URL): Promise<readonly string[]> {
    const site = await siteOf(url)
    if (isProblem(site)) return []
    if (site.kind === 'website') return site.allowedOrigins
    const pass = await passFor(await deps(), site, url)
    return pass && !isProblem(pass) ? pass.origins : []
  }

  /** Runs the pipeline without holding the visitor's request; a failure is logged loudly (ids only, never text). */
  function runPipeline(d: VisitorDeps, input: Parameters<OnVisitorMessage>[0]): void {
    void Promise.resolve()
      .then(() => d.onVisitorMessage(input))
      .catch((err) => console.error(`support: the answering pipeline failed for conversation ${input.conversationId} message ${input.messageId}`, err))
  }

  return definePublicSurface({
    rateLimit: RATE_LIMIT,
    visitorToken: (request) => readVisitorToken(request),
    allowedOrigins: async ({ url }) => originsFor(url),
    static: {
      'widget.js': { file: 'widget.js', contentType: 'text/javascript; charset=utf-8' },
      // The app's font for the chat inside an instance (Inter, SIL OFL: client/inter-LICENSE.txt).
      'inter-400.woff2': { file: 'inter-400.woff2', contentType: 'font/woff2' },
      'inter-500.woff2': { file: 'inter-500.woff2', contentType: 'font/woff2' },
    },
    routes: [
      {
        pattern: '/chat',
        kind: 'page',
        handlers: {
          GET: async (event) => {
            const { url } = event
            const locale = await visitorLanguage(event)
            const text = (status: number, key: ServerMessageKey, params: ServerParams = {}) =>
              new Response(serverMessages.t(key, locale, params), { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
            const site = await siteOf(url)
            if (isProblem(site)) return text(site.status, site.key, site.params)
            const d = await deps()
            const pass = await passFor(d, site, url)
            if (isProblem(pass)) return text(403, 'pub_needs_pass_page')
            const rules = await d.store.rules()
            const nonce = randomBytes(18).toString('base64')
            // Parents whose postMessage is believed: the website's origins, or the verified pass's.
            const parents = pass ? pass.origins : site.allowedOrigins
            const lang = url.searchParams.get('lang')
            const pageLanguage = lang && LANG.test(lang) ? lang : null
            const html = renderChatPage({ site: await lookOf(d, site), parents, locale, pageLanguage, retentionMonths: rules.retentionMonths, nonce })
            return new Response(html, {
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
                'x-content-type-options': 'nosniff',
              },
            })
          },
        },
      },
      {
        pattern: '/api/look',
        kind: 'endpoint',
        handlers: {
          GET: async (event) => {
            const { url } = event
            const locale = await visitorLanguage(event)
            const found = await siteOf(url)
            if (isProblem(found)) return refuse(found, locale)
            const d = await deps()
            const pass = await passFor(d, found, url)
            if (isProblem(pass)) return refuse(pass, locale)
            const s = (await lookOf(d, found)).style
            return json(200, { position: s.position, launcherIcon: s.launcherIcon, accentColor: s.accentColor, radius: s.radius, botName: s.botName })
          },
        },
      },
      {
        pattern: '/api/session',
        kind: 'endpoint',
        handlers: {
          POST: async (event) => {
            const locale = await visitorLanguage(event)
            const site = await siteOf(event.url)
            if (isProblem(site)) return refuse(site, locale)
            const body = await readBody(event.request, sessionBody, locale)
            if (body instanceof Response) return body
            const d = await deps()
            const pass = await passFor(d, site, event.url)
            if (isProblem(pass)) return refuse(pass, locale)
            if (!pass && event.visitor.visitorToken && (await refused(d, event.visitor.visitorToken))) return fail(403, 'pub_unavailable', locale)
            const token = event.visitor.visitorToken ?? d.newVisitorToken()
            const c = await d.store.openConversationOf(site.id, visitorSessionOf(token))
            const headers = { [VISITOR_HEADER]: token }
            if (!c) {
              // No chat yet: the tier shown is the pass's now; it is fixed on the first message.
              return json(200, { visitorToken: token, conversation: null, canTalkToPerson: reachesPerson(tierFor(pass)), messages: [] }, headers)
            }
            const messages = await d.store.messages(c.id)
            const names = await namesOf(d, messages, c)
            const view = conversationView(c, names)
            return json(200, { visitorToken: token, conversation: view, canTalkToPerson: view.canTalkToPerson, messages: messages.map((m) => visitorMessageWire(m, names)) }, headers)
          },
        },
      },
      {
        pattern: '/api/messages',
        kind: 'endpoint',
        handlers: {
          POST: async (event) => {
            const call = await visitorCall(event)
            if (call instanceof Response) return call
            const { d, site, token, pass, locale } = call
            const body = await readBody(event.request, messageBody, locale)
            if (body instanceof Response) return body
            if (!pass && body.person) return fail(400, 'pub_person_anonymous', locale)
            const at = d.now()
            const session = visitorSessionOf(token)
            const language = body.language && LANG.test(body.language) ? body.language : null
            let c = await d.store.openConversationOf(site.id, session)
            if (!c) {
              const tier = tierFor(pass)
              // The person as the instance states it (unsigned); the pass proves only the company.
              const identity = pass ? { name: body.person?.name ?? null, email: body.person?.email ?? null } : null
              c = await d.store.addConversation({
                siteId: site.id,
                visitorSession: session,
                tier,
                identity,
                email: identity?.email ?? null,
                company: pass?.company ?? null,
                companyName: pass?.companyName ?? null,
                plan: pass?.plan ?? null,
                box: pass?.box ?? null,
                state: 'open',
                holderId: null,
                area: null,
                mood: null,
                language,
                startedAt: at,
                lastMessageAt: at,
                escalatedAt: null,
                closedAt: null,
                emailAskedAt: null,
                consentAt: null,
              })
              await d.emit('support.conversation_started', { conversationId: c.id, siteId: site.id, tier })
            }
            const m = await d.store.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: body.text, sources: [], decisionIds: [], answers: {}, at })
            c = await d.store.updateConversation(c.id, { lastMessageAt: at, ...(language ? { language } : {}) })
            runPipeline(d, { conversationId: c.id, messageId: m.id, talkToPerson: false })
            const view = conversationView(c, await namesOf(d, [], c))
            return json(201, { message: visitorMessageWire(m, {}), conversation: view, canTalkToPerson: view.canTalkToPerson })
          },
        },
      },
      {
        pattern: '/api/person',
        kind: 'endpoint',
        handlers: {
          POST: async (event) => {
            const call = await visitorCall(event)
            if (call instanceof Response) return call
            const { d, site, token, locale } = call
            const c = await d.store.openConversationOf(site.id, visitorSessionOf(token))
            if (!c) return fail(409, 'pub_write_first', locale)
            // The tier the conversation was verified with; nothing the visitor sends now changes it.
            if (!reachesPerson(c.tier)) return fail(403, 'pub_no_person', locale)
            const last = (await d.store.messages(c.id)).filter((m) => m.author === 'visitor').at(-1)
            if (!last) return fail(409, 'pub_write_first', locale)
            runPipeline(d, { conversationId: c.id, messageId: last.id, talkToPerson: true })
            return json(202, { asked: true })
          },
        },
      },
      {
        pattern: '/api/email',
        kind: 'endpoint',
        handlers: {
          POST: async (event) => {
            const call = await visitorCall(event)
            if (call instanceof Response) return call
            const { d, site, token, locale } = call
            const body = await readBody(event.request, emailBody, locale)
            if (body instanceof Response) return body
            const c = await d.store.openConversationOf(site.id, visitorSessionOf(token))
            if (!c) return fail(409, 'pub_write_first', locale)
            const next = await d.store.updateConversation(c.id, { email: body.email, consentAt: c.consentAt ?? d.now() })
            // The contact is made off the request (only when the bot had asked, pipeline/run.ts contactOnConsent).
            void Promise.resolve()
              .then(() => d.onConsent(next.id))
              .catch((err) => console.error(`support: making the contact failed for conversation ${next.id}`, err))
            return json(200, { conversation: conversationView(next, await namesOf(d, [], next)) })
          },
        },
      },
      {
        pattern: '/api/events',
        kind: 'endpoint',
        handlers: {
          GET: async (event) => {
            const call = await visitorCall(event)
            if (call instanceof Response) return call
            const { d, site, token, locale } = call
            const c = await d.store.openConversationOf(site.id, visitorSessionOf(token))
            if (!c) return fail(409, 'pub_write_first', locale)
            const after = event.url.searchParams.get('after')
            return sseResponse(event.request.signal, async (send, close) => {
              let off = () => {}
              const ping = setInterval(() => send({ event: 'ping', data: '' }), SSE_PING_MS)
              const end = () => {
                clearInterval(ping)
                off()
                close()
              }
              off = d.feed.subscribe(c.id, (e: VisitorEvent) => {
                send({ event: e.type, data: JSON.stringify(e) })
                if (e.type === 'closed') end()
              })
              event.request.signal.addEventListener('abort', end, { once: true })
              // What was written while the page was not connected (it shows each message once, by its id).
              if (after) {
                const all = await d.store.messages(c.id)
                const missed = all.slice(all.findIndex((m) => m.id === after) + 1)
                const names = await namesOf(d, missed, c)
                for (const m of missed) send({ event: 'message', data: JSON.stringify({ type: 'message', ...visitorMessageWire(m, names) }) })
              }
            })
          },
        },
      },
    ],
  })
}
