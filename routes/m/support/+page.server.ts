import { error } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { act, field, member, run, type PageEvent, type ConversationView, type GapView, type MessageView, type RulesView, type SiteView } from '../../../page-server'
import { liveDependency, type Locale } from 'eigen-sdk/official'
import type { SupportMessageKey } from '../../../messages'
import { serverMessages } from '../../../server-messages'
import { CONVERSATION_STATES, MOODS, SUPPORT_MODULE_ID, TIERS } from '../../../types'

/**
 * /m/support: the Support desk, laid out like Messages. The list keeps the two kinds of channel apart —
 * the in-app assistant (the eigenEnterprise-customers channel: people asking from inside their app) and
 * the website chats — and filters through the query string: `kind` (in_app | website), `site` (one
 * channel), and any number of `state`, `tier`, `mood`, `area` (comma-separated). The picked chat is
 * `?c=<id>`; `?view=gaps` shows the knowledge gaps instead. Every button is a support.* tool run as the
 * signed-in member.
 */

export type ListedConversation = ConversationView & {
  last: { author: 'visitor' | 'bot' | 'person'; personId: string | null; text: string; at: string; failed: boolean } | null
}
type Listed = { conversations: ListedConversation[]; people: Record<string, string> }
type Opened = { conversation: ConversationView; messages: MessageView[]; gaps: GapView[]; people: Record<string, string> }
type Gaps = { areas: Array<{ area: string | null; gaps: GapView[] }> }

/** Which kind of channel: the in-app assistant (an `instances` site) or a website. */
export const CHANNEL_KINDS = ['in_app', 'website'] as const
export type ChannelKind = (typeof CHANNEL_KINDS)[number]
const kindOfSite = (k: SiteView['kind']): ChannelKind => (k === 'instances' ? 'in_app' : 'website')

function bad(name: string, value: string, set: readonly string[], locale: Locale): never {
  error(400, serverMessages.t('page_bad_filter', locale, { name, value, allowed: set.join(', ') }))
}

/** One query value of a closed set: absent → null; anything else fails loud as a 400. */
function oneOf<T extends string>(url: URL, name: string, set: readonly T[], locale: Locale): T | null {
  const v = url.searchParams.get(name)
  if (v === null || v === '') return null
  if (!(set as readonly string[]).includes(v)) bad(name, v, set, locale)
  return v as T
}

/** Comma-separated values of a closed set (or any non-empty value when `set` is null): absent → []. */
function manyOf<T extends string>(url: URL, name: string, set: readonly T[] | null, locale: Locale): T[] {
  const v = url.searchParams.get(name)
  if (v === null || v === '') return []
  const vs = [...new Set(v.split(',').map((x) => x.trim()).filter((x) => x.length > 0))]
  for (const x of vs) if (set && !(set as readonly string[]).includes(x)) bad(name, x, set, locale)
  return vs as T[]
}

export const load = (async ({ locals, url, request, depends }) => {
  // Read again the moment a chat changes (announce.ts).
  depends(liveDependency(SUPPORT_MODULE_ID))
  const { ctx, admin, locale } = await member({ locals, request })
  const [sites, rules] = await Promise.all([run<{ sites: SiteView[] }>(ctx, 'support.sites_list', {}), run<RulesView>(ctx, 'support.rules_get', {})])
  const channels = sites.sites.map((s) => ({ id: s.id, name: s.name, kind: kindOfSite(s.kind) }))
  const filter = {
    kind: oneOf(url, 'kind', CHANNEL_KINDS, locale),
    site: oneOf(url, 'site', channels.map((c) => c.id), locale),
    states: manyOf(url, 'state', CONVERSATION_STATES, locale),
    tiers: manyOf(url, 'tier', TIERS, locale),
    moods: manyOf(url, 'mood', MOODS, locale),
    areas: manyOf(url, 'area', rules.areas, locale),
  }
  const view = oneOf(url, 'view', ['gaps'] as const, locale)
  const input: Record<string, unknown> = {}
  // One channel, or every channel of one kind; a kind with no channel lists nothing (not everything).
  const siteIds = filter.site ? [filter.site] : filter.kind ? channels.filter((c) => c.kind === filter.kind).map((c) => c.id) : null
  if (siteIds) input.siteIds = siteIds
  if (filter.states.length) input.states = filter.states
  if (filter.tiers.length) input.tiers = filter.tiers
  if (filter.moods.length) input.moods = filter.moods
  if (filter.areas.length) input.areas = filter.areas
  const picked = url.searchParams.get('c')
  const [listed, opened, gaps] = await Promise.all([
    siteIds && siteIds.length === 0 ? Promise.resolve<Listed>({ conversations: [], people: {} }) : run<Listed>(ctx, 'support.conversations_list', input),
    picked ? run<Opened>(ctx, 'support.conversation_get', { conversationId: picked }) : Promise.resolve(null),
    run<Gaps>(ctx, 'support.gaps_list', {}),
  ])
  // No site has the widget: no visitor can start a chat, so the desk says so and points to Settings.
  return { admin, me: ctx.principal.id, filter, view, listed, opened, gaps, areas: rules.areas, replyFrom: rules.replyFrom, hasSite: channels.length > 0, channels }
}) satisfies PageServerLoad

const conversationAction =
  (action: 'takeOver' | 'handBack' | 'close', attempted: SupportMessageKey, tool: string) =>
  async ({ locals, request }: PageEvent) => {
    const { ctx, locale } = await member({ locals, request })
    const conversationId = field(await request.formData(), 'conversationId')
    const out = await act(action, attempted, tool, { conversationId }, ctx, locale)
    return out.ok ? { action, ok: true as const } : out.failure
  }

export const actions = {
  /** support.take_over: you hold it; the bot goes quiet. */
  takeOver: conversationAction('takeOver', 'support_attempted_take_over', 'support.take_over'),
  /** support.reply: your words to the visitor. */
  reply: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const out = await act('reply', 'support_attempted_reply', 'support.reply', { conversationId: field(form, 'conversationId'), text: field(form, 'text') }, ctx, locale)
    return out.ok ? { action: 'reply' as const, ok: true as const } : out.failure
  },
  /** support.reply_by_email: a chat that waits for us, answered to the visitor's email (plan §3.3). */
  replyByEmail: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const out = await act('replyByEmail', 'support_attempted_reply_by_email', 'support.reply_by_email', { conversationId: field(form, 'conversationId'), text: field(form, 'text') }, ctx, locale)
    return out.ok ? { action: 'replyByEmail' as const, ok: true as const } : out.failure
  },
  /** support.hand_back: the AI answers again. */
  handBack: conversationAction('handBack', 'support_attempted_hand_back', 'support.hand_back'),
  /** support.close. */
  close: conversationAction('close', 'support_attempted_close', 'support.close'),
  /** support.file_answer for a knowledge gap (a desk answer). */
  fileAnswer: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const input = { gapId: field(form, 'gapId'), question: field(form, 'question'), answer: field(form, 'answer') }
    const out = await act('fileAnswer', 'support_attempted_file', 'support.file_answer', input, ctx, locale)
    return out.ok ? { action: 'fileAnswer' as const, ok: true as const } : out.failure
  },
} satisfies Actions
