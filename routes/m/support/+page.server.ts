import { error } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { act, field, member, run, type PageEvent, type ConversationView, type GapView, type MessageView, type RulesView, type SiteView } from '../../../page-server'
import type { Locale } from 'eigen-sdk/official'
import type { SupportMessageKey } from '../../../messages'
import { serverMessages } from '../../../server-messages'
import { CONVERSATION_STATES, MOODS, TIERS } from '../../../types'

/**
 * /m/support: the Support desk. Conversations (filtered by channel = site, state, tier and mood through
 * the query string), the picked one (?c=<id>) with its messages, and the knowledge gaps. Every button is a
 * support.* tool run as the signed-in member.
 */

type Listed = { conversations: ConversationView[]; people: Record<string, string> }
type Opened = { conversation: ConversationView; messages: MessageView[]; gaps: GapView[]; people: Record<string, string> }
type Gaps = { areas: Array<{ area: string | null; gaps: GapView[] }> }

/** One query value of a closed set: absent → null; anything else fails loud as a 400. */
function oneOf<T extends string>(url: URL, name: string, set: readonly T[], locale: Locale): T | null {
  const v = url.searchParams.get(name)
  if (v === null || v === '') return null
  if (!(set as readonly string[]).includes(v)) error(400, serverMessages.t('page_bad_filter', locale, { name, value: v, allowed: set.join(', ') }))
  return v as T
}

export const load = (async ({ locals, url, request }) => {
  const { ctx, admin, locale } = await member({ locals, request })
  const sites = await run<{ sites: SiteView[] }>(ctx, 'support.sites_list', {})
  const filter = {
    site: oneOf(url, 'site', sites.sites.map((s) => s.id), locale),
    state: oneOf(url, 'state', CONVERSATION_STATES, locale),
    tier: oneOf(url, 'tier', TIERS, locale),
    mood: oneOf(url, 'mood', MOODS, locale),
  }
  const input: Record<string, unknown> = {}
  if (filter.site) input.siteIds = [filter.site]
  if (filter.state) input.states = [filter.state]
  if (filter.tier) input.tiers = [filter.tier]
  if (filter.mood) input.moods = [filter.mood]
  const picked = url.searchParams.get('c')
  const [listed, opened, gaps, rules] = await Promise.all([
    run<Listed>(ctx, 'support.conversations_list', input),
    picked ? run<Opened>(ctx, 'support.conversation_get', { conversationId: picked }) : Promise.resolve(null),
    run<Gaps>(ctx, 'support.gaps_list', {}),
    run<RulesView>(ctx, 'support.rules_get', {}),
  ])
  // No site has the widget: no visitor can start a chat, so the desk says so and points to Settings.
  // The channels (sites) for the filter: id and name only.
  const channels = sites.sites.map((s) => ({ id: s.id, name: s.name }))
  return { admin, me: ctx.principal.id, filter, listed, opened, gaps, replyFrom: rules.replyFrom, hasSite: channels.length > 0, channels }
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
