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
  type DriveFoldersView,
  type DutyView,
  type KnowledgeView,
  type ReadinessView,
  type RulesView,
  type SenderView,
  type SiteView,
  type WhoView,
} from '../../../../page-server'
import { serverMessages } from '../../../../server-messages'

/**
 * /m/support/settings: duty, rules, sites (a website's origins, an instances site's pass issuer, the
 * look) and knowledge sources. Every button is a support.* tool run as the signed-in member; the tools
 * decide who may (admins for most). No site has a secret.
 */

/** A picker's choices for an admin; a failure (Calendar or Email off, a refusal) is shown at the picker, never hidden. */
async function choices<T>(ctx: RegistryCall, attempted: string, tool: string, input: Record<string, unknown> = {}): Promise<{ ok: true; value: T } | { ok: false; error: PageErrorReport }> {
  try {
    return { ok: true, value: await run<T>(ctx, tool, input) }
  } catch (err) {
    return { ok: false, error: listingFailed(attempted, tool, err) }
  }
}

export const load = (async ({ locals, request, url }) => {
  const { ctx, admin, locale } = await member({ locals, request })
  const [readiness, duty, who, rules, sites, knowledge] = await Promise.all([
    run<ReadinessView>(ctx, 'support.ai_readiness', {}),
    run<DutyView>(ctx, 'support.duty_get', {}),
    run<WhoView>(ctx, 'support.who_is_on_duty', {}),
    run<RulesView>(ctx, 'support.rules_get', {}),
    run<{ sites: SiteView[] }>(ctx, 'support.sites_list', {}),
    run<KnowledgeView>(ctx, 'support.knowledge_sources_get', {}),
  ])
  // The pickers' choices (admin tools): the owner's booking pages, the Email module's senders.
  const [bookingPages, senders] = admin
    ? await Promise.all([
        choices<{ pages: BookingPageView[] }>(ctx, serverMessages.t('page_listing_booking', locale), 'support.booking_pages'),
        choices<{ senders: SenderView[] }>(ctx, serverMessages.t('page_listing_senders', locale), 'support.reply_senders'),
      ])
    : [null, null]
  // The chosen knowledge folder, by name; one this admin can't open (or Drive off) is said at the picker.
  const folder =
    admin && knowledge.driveFolderId
      ? await choices<DriveFoldersView>(ctx, serverMessages.t('page_listing_folders', locale), 'support.drive_folders', { folderId: knowledge.driveFolderId })
      : null
  // ?add: the desk's "Add a support chat" opens the dialog.
  return { add: url.searchParams.has('add'), admin, me: ctx.principal.id, readiness, duty, who, rules, sites: sites.sites, knowledge, folder, bookingPages, senders }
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
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const count = int(form, 'slots')
    const slots = Array.from({ length: Number.isInteger(count) ? count : 0 }, (_, i) => ({
      personId: field(form, `slot-${i}-person`),
      weekday: int(form, `slot-${i}-weekday`),
      start: field(form, `slot-${i}-start`),
      end: field(form, `slot-${i}-end`),
      timeZone: field(form, `slot-${i}-tz`),
    })).filter((s) => s.personId !== '')
    const out = await act('duty', 'support_attempted_duty', 'support.duty_set', { defaultPersonId: orNull(field(form, 'defaultPersonId')), slots }, ctx, locale)
    return out.ok ? { action: 'duty' as const, ok: true as const } : out.failure
  },
  /** support.duty_override add. */
  overrideAdd: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const add: Record<string, unknown> = { from: field(form, 'from'), to: field(form, 'to'), timeZone: field(form, 'timeZone') }
    const personId = orNull(field(form, 'personId'))
    if (personId) add.personId = personId
    const out = await act('override', 'support_attempted_override', 'support.duty_override', { add }, ctx, locale)
    return out.ok ? { action: 'override' as const, ok: true as const } : out.failure
  },
  /** support.duty_override remove. */
  overrideRemove: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const out = await act('override', 'support_attempted_override', 'support.duty_override', { remove: field(await request.formData(), 'id') }, ctx, locale)
    return out.ok ? { action: 'override' as const, ok: true as const } : out.failure
  },
  /** support.rules_set. */
  rules: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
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
    const out = await act('rules', 'support_attempted_rules', 'support.rules_set', input, ctx, locale)
    return out.ok ? { action: 'rules' as const, ok: true as const } : out.failure
  },
  /** support.site_create: a website (name, origins) or the instances channel (name, pass issuer). */
  siteCreate: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const kind = field(form, 'kind')
    const input = kind === 'instances' ? { name: field(form, 'name'), kind, passIssuer: field(form, 'passIssuer') } : { name: field(form, 'name'), kind, allowedOrigins: lines(form, 'origins') }
    const out = await act<{ site: SiteView }>('siteCreate', 'support_attempted_site_create', 'support.site_create', input, ctx, locale)
    return out.ok ? { action: 'siteCreate' as const, ok: true as const, siteId: out.value.site.id } : out.failure
  },
  /** support.site_update: the name, and a website's origins or an instances site's pass issuer. */
  siteUpdate: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const siteId = field(form, 'siteId')
    const input = form.has('passIssuer') ? { siteId, name: field(form, 'name'), passIssuer: field(form, 'passIssuer') } : { siteId, name: field(form, 'name'), allowedOrigins: lines(form, 'origins') }
    const out = await act('siteUpdate', 'support_attempted_site_update', 'support.site_update', input, ctx, locale)
    return out.ok ? { action: 'siteUpdate' as const, ok: true as const } : out.failure
  },
  /** support.style_set: the whole form; an empty colour is the brand's. */
  style: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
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
    const out = await act('style', 'support_attempted_style', 'support.style_set', { siteId: field(form, 'siteId'), style }, ctx, locale)
    return out.ok ? { action: 'style' as const, ok: true as const } : out.failure
  },
  /** support.drive_folders: one level for the folder picker (folderId '' = the top). */
  folders: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const folderId = orNull(field(await request.formData(), 'folderId'))
    const out = await act<DriveFoldersView>('folders', 'support_folder_title', 'support.drive_folders', { folderId }, ctx, locale)
    return out.ok ? { action: 'folders' as const, ok: true as const, level: out.value } : out.failure
  },
  /** support.knowledge_sources_set. */
  knowledge: async ({ locals, request }) => {
    const { ctx, locale } = await member({ locals, request })
    const form = await request.formData()
    const input = { websitePages: form.get('websitePages') === 'on', driveFolderId: orNull(field(form, 'driveFolderId')), wikiPages: lines(form, 'wikiPages') }
    const out = await act('knowledge', 'support_attempted_knowledge', 'support.knowledge_sources_set', input, ctx, locale)
    return out.ok ? { action: 'knowledge' as const, ok: true as const } : out.failure
  },
} satisfies Actions
