import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import type { PageErrorReport, RegistryCall } from 'eigen-sdk/official'
import {
  act,
  field,
  lines,
  listingFailed,
  member,
  run,
  type BookingPageView,
  type DutyView,
  type KnowledgeView,
  type RulesView,
  type SenderView,
  type SiteView,
  type WhoView,
} from '../../../../page-server'

/**
 * /m/support/settings: duty, rules, websites (origins, secret, look) and knowledge sources. Every button
 * is a support.* tool run as the signed-in member; the tools decide who may (admins for most).
 * A site secret comes back from create / rotate / reveal only in this page's action result, never in
 * the load, so it is shown once to the person who asked.
 */

/** A picker's choices for an admin; a failure (Calendar or Email off, a refusal) is shown at the picker, never hidden. */
async function choices<T>(ctx: RegistryCall, attempted: string, tool: string): Promise<{ ok: true; value: T } | { ok: false; error: PageErrorReport }> {
  try {
    return { ok: true, value: await run<T>(ctx, tool, {}) }
  } catch (err) {
    return { ok: false, error: listingFailed(attempted, tool, err) }
  }
}

export const load = (async ({ locals }) => {
  const { ctx, admin } = await member(locals)
  const [duty, who, rules, sites, knowledge] = await Promise.all([
    run<DutyView>(ctx, 'support.duty_get', {}),
    run<WhoView>(ctx, 'support.who_is_on_duty', {}),
    run<RulesView>(ctx, 'support.rules_get', {}),
    run<{ sites: SiteView[] }>(ctx, 'support.sites_list', {}),
    run<KnowledgeView>(ctx, 'support.knowledge_sources_get', {}),
  ])
  // The pickers' choices (admin tools): the owner's booking pages, the Email module's senders.
  const [bookingPages, senders] = admin
    ? await Promise.all([
        choices<{ pages: BookingPageView[] }>(ctx, 'Listing the booking pages', 'support.booking_pages'),
        choices<{ senders: SenderView[] }>(ctx, 'Listing the email senders', 'support.reply_senders'),
      ])
    : [null, null]
  return { admin, me: ctx.principal.id, duty, who, rules, sites: sites.sites, knowledge, bookingPages, senders }
}) satisfies PageServerLoad

const int = (form: FormData, name: string): number => {
  const raw = field(form, name).trim()
  const n = Number(raw)
  if (raw === '' || !Number.isInteger(n)) return Number.NaN // the tool refuses it with its own message
  return n
}
const orNull = (v: string) => (v.trim() === '' ? null : v.trim())

export const actions = {
  /** support.duty_set: the default person and the weekly slots (the form's rows, slot-<n>-*). */
  duty: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const count = int(form, 'slots')
    const slots = Array.from({ length: Number.isInteger(count) ? count : 0 }, (_, i) => ({
      personId: field(form, `slot-${i}-person`),
      weekday: int(form, `slot-${i}-weekday`),
      start: field(form, `slot-${i}-start`),
      end: field(form, `slot-${i}-end`),
      timeZone: field(form, `slot-${i}-tz`),
    })).filter((s) => s.personId !== '')
    const out = await act('duty', 'Saving the duty', 'support.duty_set', { defaultPersonId: orNull(field(form, 'defaultPersonId')), slots }, ctx)
    return out.ok ? { action: 'duty' as const, ok: true as const } : out.failure
  },
  /** support.duty_override add. */
  overrideAdd: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const add: Record<string, unknown> = { from: field(form, 'from'), to: field(form, 'to'), timeZone: field(form, 'timeZone') }
    const personId = orNull(field(form, 'personId'))
    if (personId) add.personId = personId
    const out = await act('override', 'Changing who covers', 'support.duty_override', { add }, ctx)
    return out.ok ? { action: 'override' as const, ok: true as const } : out.failure
  },
  /** support.duty_override remove. */
  overrideRemove: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const out = await act('override', 'Changing who covers', 'support.duty_override', { remove: field(await request.formData(), 'id') }, ctx)
    return out.ok ? { action: 'override' as const, ok: true as const } : out.failure
  },
  /** support.rules_set. */
  rules: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const input = {
      areas: lines(form, 'areas'),
      costCapCents: int(form, 'costCapCents'),
      retentionMonths: int(form, 'retentionMonths'),
      bookingPageId: orNull(field(form, 'bookingPageId')),
      docsUrl: orNull(field(form, 'docsUrl')),
      pickupMinutes: int(form, 'pickupMinutes'),
      replyFrom: orNull(field(form, 'replyFrom')),
    }
    const out = await act('rules', 'Saving the rules', 'support.rules_set', input, ctx)
    return out.ok ? { action: 'rules' as const, ok: true as const } : out.failure
  },
  /** support.site_create: the secret comes back once, to this page only. */
  siteCreate: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const out = await act<{ site: SiteView; secret: string | null }>('siteCreate', 'Adding the website', 'support.site_create', { name: field(form, 'name'), allowedOrigins: lines(form, 'origins') }, ctx)
    return out.ok ? { action: 'siteCreate' as const, ok: true as const, siteId: out.value.site.id, secret: out.value.secret } : out.failure
  },
  /** support.site_update: name and origins. */
  siteUpdate: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const out = await act('siteUpdate', 'Saving the website', 'support.site_update', { siteId: field(form, 'siteId'), name: field(form, 'name'), allowedOrigins: lines(form, 'origins') }, ctx)
    return out.ok ? { action: 'siteUpdate' as const, ok: true as const } : out.failure
  },
  /** support.site_secret_reveal: shown in the action result only. */
  reveal: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const siteId = field(await request.formData(), 'siteId')
    const out = await act<{ secret: string }>('reveal', 'Revealing the secret', 'support.site_secret_reveal', { siteId }, ctx)
    return out.ok ? { action: 'reveal' as const, ok: true as const, siteId, secret: out.value.secret } : out.failure
  },
  /** support.site_secret_rotate: the new secret, shown once. */
  rotate: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const siteId = field(await request.formData(), 'siteId')
    const out = await act<{ secret: string }>('rotate', 'Making a new secret', 'support.site_secret_rotate', { siteId }, ctx)
    return out.ok ? { action: 'rotate' as const, ok: true as const, siteId, secret: out.value.secret } : out.failure
  },
  /** support.style_set: the whole form; an empty colour is the brand's. */
  style: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const style = {
      accentColor: form.get('brandAccent') === 'on' ? null : field(form, 'accentColor'),
      radius: int(form, 'radius'),
      position: field(form, 'position'),
      launcherIcon: field(form, 'launcherIcon'),
      botName: field(form, 'botName'),
      greeting: field(form, 'greeting'),
      suggestedQuestions: lines(form, 'suggestedQuestions'),
    }
    const out = await act('style', 'Saving the look', 'support.style_set', { siteId: field(form, 'siteId'), style }, ctx)
    return out.ok ? { action: 'style' as const, ok: true as const } : out.failure
  },
  /** support.knowledge_sources_set. */
  knowledge: async ({ locals, request }) => {
    const { ctx } = await member(locals)
    const form = await request.formData()
    const input = { websitePages: form.get('websitePages') === 'on', driveFolderId: orNull(field(form, 'driveFolderId')), wikiPages: lines(form, 'wikiPages') }
    const out = await act('knowledge', 'Saving the knowledge sources', 'support.knowledge_sources_set', input, ctx)
    return out.ok ? { action: 'knowledge' as const, ok: true as const } : out.failure
  },
} satisfies Actions
