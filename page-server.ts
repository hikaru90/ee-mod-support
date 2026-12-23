import { randomUUID } from 'node:crypto'
import { error, fail } from '@sveltejs/kit'
import { pageHost, readerLocale, toolErrorCode, type Locale, type PageErrorReport, type RegistryCall } from 'eigen-sdk/official'
import { supportMessages, type SupportMessageKey } from './messages'
import { serverMessages } from './server-messages'
import type { ModuleRequestEvent } from 'eigen-sdk/official/ui/types'

/**
 * What the Support pages (/m/support and its /settings) share on the server: the signed-in member as
 * a registry caller, and running a support.* tool as them. Both pages are clients of the tools only, so
 * the CLI, MCP and the agent do exactly what they do.
 */

/** The request a page's load or action answers: its reader's language comes from it (readerLocale). */
export type PageEvent = { request: Request; locals: ModuleRequestEvent['locals'] }

export async function member(event: PageEvent): Promise<{ ctx: RegistryCall; admin: boolean; locale: Locale }> {
  const { locals } = event
  const locale = await readerLocale(event)
  if (!locals.user) error(401, serverMessages.t('page_sign_in', locale))
  const m = await pageHost().member(locals.user.id)
  if (!m) error(403, serverMessages.t('page_members_only', locale))
  return { ctx: { principal: { id: m.id, kind: 'human', roles: m.roles }, requestId: randomUUID() }, admin: m.admin, locale }
}

export async function run<T>(ctx: RegistryCall, tool: string, input: Record<string, unknown>): Promise<T> {
  return (await pageHost().run(tool, input, ctx)) as T
}

const refused = (action: string, attempted: string, tool: string, input: Record<string, unknown>, err: Error) =>
  fail(400, { action, ...pageHost().errorReport(err, { attempted, tool, input, plain: () => err.message }) })

type Done<T> = { ok: true; value: T } | { ok: false; failure: ReturnType<typeof refused> }

/** An action's tool call: a refusal (its message says what to do) is shown; anything else is a crash. */
export async function act<T>(action: string, attempted: SupportMessageKey, tool: string, input: Record<string, unknown>, ctx: RegistryCall, locale: Locale): Promise<Done<T>> {
  try {
    return { ok: true, value: await run<T>(ctx, tool, input) }
  } catch (err) {
    if (toolErrorCode(err) === null) throw err
    return { ok: false, failure: refused(action, supportMessages.t(attempted, locale), tool, input, err as Error) }
  }
}

export const listingFailed = (attempted: string, tool: string, err: unknown): PageErrorReport =>
  pageHost().errorReport(err, { attempted, tool, input: {}, plain: (e) => (e instanceof Error ? e.message : String(e)) })

export const field = (form: FormData, name: string): string => {
  const v = form.get(name)
  return typeof v === 'string' ? v : ''
}

/** A textarea's lines, trimmed, empty ones dropped. */
export const lines = (form: FormData, name: string): string[] =>
  field(form, name)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

// ── Tool outputs as the pages read them ───────────────────────────────────────────────────────

export type ConversationView = {
  id: string
  siteId: string
  tier: 'visitor' | 'user' | 'pro'
  visitorIdentity: { email: string | null; name: string | null } | null
  email: string | null
  company: string | null
  companyName: string | null
  plan: 'pro' | 'free' | null
  box: string | null
  state: 'open' | 'waiting' | 'with_person' | 'closed'
  holderId: string | null
  area: string | null
  mood: 'calm' | 'unsure' | 'annoyed' | 'angry' | null
  language: string | null
  startedAt: string
  lastMessageAt: string
  escalatedAt: string | null
  closedAt: string | null
  consentAt: string | null
}
export type MessageView = {
  id: string
  author: 'visitor' | 'bot' | 'person'
  personId: string | null
  text: string
  sources: Array<{ kind: string; ref: string; title: string; url: string | null }>
  answers: Record<string, string>
  at: string
  /** Set when the pipeline could not answer it because the company's AI is not ready (with the reason). */
  failedAt: string | null
  failure: string | null
}
/** support.ai_readiness: whether the company's AI can run the chat, and why not. */
export type ReadinessView = { ready: boolean; problems: Array<{ slot: string; message: string }> }
export type GapView = { id: string; conversationId: string; question: string; area: string | null; foundAt: string; answeredAt: string | null }
export type StyleView = {
  accentColor: string | null
  backgroundColor: string | null
  textColor: string | null
  radius: number
  position: 'bottom-right' | 'bottom-left'
  launcherIcon: 'chat' | 'help' | 'sparkle'
  botName: string
  botAvatarUrl: string | null
  greeting: string
  suggestedQuestions: string[]
}
export type SiteView = { id: string; name: string; kind: 'website' | 'instances'; allowedOrigins: string[]; passIssuer: string | null; /** The line a website is given; null for the customers channel. */ installLine: string | null; style: StyleView; createdAt: string }
export type DutyView = {
  defaultPersonId: string | null
  slots: Array<{ id: string; personId: string; weekday: number; start: string; end: string; timeZone: string }>
  overrides: Array<{ id: string; personId: string; from: string; to: string; timeZone: string }>
  people: Record<string, string>
  members: Array<{ id: string; name: string }>
}
export type WhoView = { onDuty: { personId: string; via: 'override' | 'slot'; until: string } | null; fallback: string | null; nextAt: string | null; people: Record<string, string> }
export type RulesView = {
  areas: string[]
  costCapCents: number
  retentionMonths: number
  bookingPageId: string | null
  docsUrl: string | null
  pickupMinutes: number
  replyFrom: string | null
}
export type BookingPageView = { id: string; title: string; active: boolean; url: string }
export type SenderView = { address: string; displayName: string | null; isDefault: boolean }
/** support.drive_folders: one level of Drive's folders. */
export type DriveFoldersView = { folder: { id: string; name: string; files: number } | null; path: Array<{ id: string; name: string }>; folders: Array<{ id: string; name: string }> }
export type KnowledgeView = { websitePages: boolean; driveFolderId: string | null; wikiPages: string[] }
