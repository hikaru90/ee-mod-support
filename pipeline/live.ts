import { z } from 'zod'
import {
  aiReadinessOf,
  backgroundOf,
  companyOf,
  decisionsOf,
  embeddingsOf,
  extractChatContent,
  hubServices,
  notificationsOf,
  personLocale,
  presenceOf,
  toolRefusal,
  type OfficialModuleContext,
  type RegistryCall,
  type ToolContext,
} from 'eigen-sdk/official'
import { parseColor } from 'eigen-sdk/official/brand-theme'
import { supportFeed } from '../feed'
import { boundSupportContext } from '../live'
import { PgSupportStore } from '../db-store'
import type { DriveFolders } from '../tools'
import { SUPPORT_AI_SLOTS, SUPPORT_MODULE_ID, SUPPORT_PAGE } from '../types'
import type { PipelineDeps, SourceDoc } from './deps'
import { PgPipelineStore } from './store'
import { tick } from './chores'

/**
 * The pipeline's wiring to the SDK (official.ts binds the context; nothing here runs at import).
 *
 *  - Clef: decisionsOf(ctx).decide; the LLM: ctx.llm.chat (task `support.answer`); embeddings:
 *    embeddingsOf(ctx) (task `support.knowledge`). A visitor is nobody's account: model calls are
 *    billed to the company through its owner (companyOf(ctx).ownerId), and fail loud without one.
 *  - Other modules' tools (Website, Drive, Wiki, Contacts, Calendar) through ctx.registry as the owner,
 *    marked via module: the bot itself holds no registry and no rights (plan §2.4, §3.2).
 *  - The feed: the module's process feed (`supportFeed`, feed.ts, visitor-surface stream).
 *  - Do-not-disturb: Messages' presence tracker (presenceOf(ctx)).
 *  - Scope: the pipeline runs after the visitor's request has ended, and on the tick, where the core has
 *    no database scope and every one of these calls throws "getDb() was called outside an active request".
 *    So each call that reaches the core runs in the scope of the person it acts for (`asOwner`, asPerson),
 *    one call at a time: no connection is held between them.
 */

const TASK_ANSWER = 'support.answer'
const TASK_KNOWLEDGE = 'support.knowledge'

async function owner(ctx: OfficialModuleContext): Promise<string> {
  const id = await companyOf(ctx).ownerId()
  if (!id) throw new Error('support: the company has no owner to bill the support chat’s AI to')
  return id
}

/** Runs `fn` in the owner's database scope (see Scope above) with their id. */
async function asOwner<T>(ctx: OfficialModuleContext, fn: (ownerId: string) => Promise<T>): Promise<T> {
  const id = await owner(ctx)
  return ctx.people.asPerson(id, () => fn(id))
}

async function asCompany(ctx: OfficialModuleContext): Promise<RegistryCall> {
  return {
    principal: { id: await owner(ctx), kind: 'human', roles: ['admin'], via: 'module', moduleId: SUPPORT_MODULE_ID },
    requestId: `support-${Date.now().toString(36)}`,
  }
}

const run = async <T>(ctx: OfficialModuleContext, tool: string, input: unknown, shape: z.ZodType<T>): Promise<T> => {
  const out = await asOwner(ctx, async () => ctx.registry.execute(tool, input, await asCompany(ctx)))
  const parsed = shape.safeParse(out)
  if (!parsed.success) throw new Error(`support: ${tool} answered an unexpected shape: ${parsed.error.message}`)
  return parsed.data
}

/** Provider-reported USD of a gateway response (`cost` or `usage.cost`); a response without one fails loud (the cap needs it). */
export function costOf(response: unknown): number {
  const r = response as { cost?: unknown; usage?: { cost?: unknown } } | null
  const cost = typeof r?.cost === 'number' ? r.cost : typeof r?.usage?.cost === 'number' ? r.usage.cost : null
  if (cost === null || !Number.isFinite(cost) || cost < 0) throw new Error('support: the gateway reported no cost for the answer (the per-chat cost cap needs it)')
  return cost
}

// Shapes as ee-mod-website's tools return them (store.ts WebsitePage; get_page answers the page or null;
// site_info: {url, pages:[{slug,title,status,url}]}, on the site's own domain when it has one, else on the console).
const websiteList = z.array(z.object({ slug: z.string(), title: z.string(), kind: z.enum(['page', 'doc']), visibility: z.enum(['private', 'public']) }).passthrough())
const websitePage = z.object({ slug: z.string(), title: z.string(), body: z.string() }).passthrough()
const siteInfo = z
  .object({ url: z.string().url(), pages: z.array(z.object({ slug: z.string(), title: z.string(), status: z.enum(['published', 'draft']), url: z.string().url() }).passthrough()) })
  .passthrough()
const driveList = z.object({ items: z.array(z.object({ type: z.enum(['file', 'folder']), id: z.string(), name: z.string(), mime: z.string().optional() }).passthrough()) }).passthrough()
const driveRead = z.object({ file: z.object({ id: z.string(), name: z.string() }).passthrough(), content: z.string() }).passthrough()
const wikiRead = z.object({ pages: z.array(z.object({ slug: z.string(), title: z.string(), body: z.string() }).passthrough()) })
// As ee-mod-calendar's calendar.booking_pages returns them (booking.ts BookingPageDto): `active`, and `path` (/book/<slug>).
const bookingPages = z.object({ pages: z.array(z.object({ id: z.string(), title: z.string(), path: z.string().min(1), active: z.boolean() }).passthrough()) })
// As the Email module's email.sender_list returns them (core src/lib/core-modules/email/platform/tools.ts).
const senderList = z.array(z.object({ address: z.string(), displayName: z.string().nullable(), isDefault: z.boolean() }).passthrough())
// As Brand's brand.visual_set_list returns them (BrandVisualSet: status draft|active|retired, cssVars by role).
const visualSets = z.array(z.object({ id: z.string(), status: z.enum(['draft', 'active', 'retired']), cssVars: z.record(z.string(), z.string()) }).passthrough())

/** The company's public website origin from website.site_info; throws when the site has no domain of its own (its links would be the console). */
async function publicSite(ctx: OfficialModuleContext): Promise<z.infer<typeof siteInfo>> {
  const info = await run(ctx, 'website.site_info', {}, siteInfo)
  if (new URL(info.url).origin === new URL(await hubServices(ctx).origin()).origin)
    throw new Error('support: the website has no public domain of its own (website.site_info links to this console), so its pages are not cited to visitors until it has one')
  return info
}

/** A Calendar booking page of the company owner, as the rules' picker lists it. */
export type BookingPageOption = { id: string; title: string; active: boolean; url: string }

/**
 * The company owner's booking pages (calendar.booking_pages as the owner): the pipeline hands out the
 * rules' page as the owner, so only the owner's pages can be chosen.
 */
export async function ownerBookingPages(): Promise<BookingPageOption[]> {
  const ctx = boundSupportContext()
  const { pages } = await run(ctx, 'calendar.booking_pages', {}, bookingPages)
  const o = await hubServices(ctx).origin()
  return pages.map((p) => ({ id: p.id, title: p.title, active: p.active, url: `${o}${p.path}` }))
}

/** A registry call carried by Support for the person who called its tool (provenance via: 'module', never more rights). */
export const carriedFor = (call: ToolContext): RegistryCall => ({
  principal: { id: call.principal.id, kind: call.principal.kind, roles: [...call.principal.roles], via: 'module', moduleId: SUPPORT_MODULE_ID, ...(call.principal.agentId ? { agentId: call.principal.agentId } : {}) },
  requestId: call.requestId,
})

const folderRef = z.object({ id: z.string(), name: z.string() })
const folderItems = z.array(folderRef.extend({ type: z.enum(['file', 'folder']) }).passthrough())
const driveLevel = z.object({ folder: folderRef.passthrough().nullable(), path: z.array(folderRef.passthrough()), items: folderItems }).passthrough()
const driveShared = z.object({ items: folderItems }).passthrough()

/** One level of Drive's folders as the person asking; the top level adds the folders shared with them. */
export async function driveFolders(call: ToolContext, folderId: string | null): Promise<DriveFolders> {
  const ctx = boundSupportContext()
  const as = carriedFor(call)
  const read = async <T>(tool: string, input: unknown, shape: z.ZodType<T>): Promise<T> => {
    const out = await ctx.registry.execute(tool, input, as).catch((err: unknown) => {
      throw driveRefuses(err) ? toolRefusal('data_not_found', err.message) : err
    })
    const parsed = shape.safeParse(out)
    if (!parsed.success) throw new Error(`support: ${tool} answered an unexpected shape: ${parsed.error.message}`)
    return parsed.data
  }
  const [level, shared] = await Promise.all([
    read('drive.list', { folder_id: folderId }, driveLevel),
    folderId === null ? read('drive.shared_with_me', {}, driveShared) : { items: [] },
  ])
  const ref = (f: { id: string; name: string }) => ({ id: f.id, name: f.name })
  const folders = new Map([...level.items, ...shared.items].filter((i) => i.type === 'folder').map((f) => [f.id, ref(f)]))
  return {
    folder: level.folder ? { ...ref(level.folder), files: level.items.filter((i) => i.type === 'file').length } : null,
    path: level.path.map(ref),
    folders: [...folders.values()],
  }
}

/** Whether `err` is Drive saying the item is missing or not this person's (its DriveError: another bundle's class without a name of its own, so known by its code; only used on Drive's own calls). */
const driveRefuses = (err: unknown): err is Error =>
  err instanceof Error && ['not_found', 'forbidden'].includes(String((err as Error & { code?: unknown }).code))

/** Whether the owner can open a Drive folder. */
export async function ownerOpensFolder(folderId: string): Promise<boolean> {
  try {
    await run(boundSupportContext(), 'drive.list', { folder_id: folderId }, driveList)
    return true
  } catch (err) {
    if (driveRefuses(err)) return false
    throw err
  }
}

export type EmailSender = { address: string; displayName: string | null; isDefault: boolean }

/** The Email module's senders (email.sender_list), as the person asking. */
export async function emailSenders(call: ToolContext): Promise<EmailSender[]> {
  const ctx = boundSupportContext()
  const out = await ctx.registry.execute('email.sender_list', {}, carriedFor(call))
  const parsed = senderList.safeParse(out)
  if (!parsed.success) throw new Error(`support: email.sender_list answered an unexpected shape: ${parsed.error.message}`)
  return parsed.data.map((s) => ({ address: s.address, displayName: s.displayName, isDefault: s.isDefault }))
}

/** One email through the Email module's email.send_mail, as the person replying (its permission and approval gate apply). */
export async function sendMailAs(call: ToolContext, mail: { to: string; from: string; replyTo: string; subject: string; text: string; html: string }): Promise<void> {
  await boundSupportContext().registry.execute('email.send_mail', mail, carriedFor(call))
}

/** Colours the chat uses when a site's style leaves them empty (plan §3.5). */
export type BrandColors = { accent: string; background: string; text: string }

const hex = (value: string, what: string): string => {
  const c = parseColor(value, what)
  const to = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 255).toString(16).padStart(2, '0')
  return `#${to(c.r)}${to(c.g)}${to(c.b)}`
}

/**
 * The active Brand visual set's colours (--primary, --background, --foreground as #RRGGBB), read with
 * Brand's brand.visual_set_list as the owner: the SDK's brand-theme entry is pure helpers and has no
 * reader for the active set. Null when Brand is off or no set is active (the chat's own neutral scheme);
 * an active set missing one of the three roles fails loud.
 */
export async function brandColors(): Promise<BrandColors | null> {
  const ctx = boundSupportContext()
  if (!(await ctx.activations.get('brand'))) return null
  const active = (await run(ctx, 'brand.visual_set_list', {}, visualSets)).filter((v) => v.status === 'active')
  if (active.length === 0) return null
  if (active.length > 1) throw new Error(`support: Brand answered ${active.length} active visual sets; there is one`)
  const vars = active[0].cssVars
  const role = (name: string) => {
    const v = vars[name]
    if (!v) throw new Error(`support: the active Brand visual set ${active[0].id} has no ${name}`)
    return hex(v, `brand ${name}`)
  }
  return { accent: role('--primary'), background: role('--background'), text: role('--foreground') }
}

export async function pipelineDeps(): Promise<PipelineDeps> {
  const ctx = boundSupportContext()
  const origin = () => hubServices(ctx).origin()
  return {
    now: () => new Date(),
    store: new PgSupportStore(ctx.data.db()),
    pipeline: new PgPipelineStore(ctx.data.db()),
    decide: async (kind, input) => asOwner(ctx, (requestedBy) => decisionsOf(ctx).decide(kind, input, { requestedBy })),
    write: async (messages) => {
      const response = await asOwner(ctx, (userId) => ctx.llm.chat({ userId, messages, task: TASK_ANSWER, temperature: 0.2, maxTokens: 700 }))
      const text = extractChatContent(response).trim()
      if (!text) throw new Error('support: the model wrote an empty answer')
      return { text, costUsd: costOf(response) }
    },
    embed: async (inputs, billTo) => {
      const payer = billTo ?? (await owner(ctx))
      return ctx.people.asPerson(payer, () => embeddingsOf(ctx).embed(payer, inputs, TASK_KNOWLEDGE))
    },
    publish: (conversationId, event) => supportFeed.publish(conversationId, event),
    emit: (type, payload) => ctx.events.emit(type, payload),
    push: (personId, payload) => ctx.people.asPerson(personId, () => ctx.push.toPerson(personId, payload)),
    aiReadiness: () => asOwner(ctx, () => aiReadinessOf(ctx).check([...SUPPORT_AI_SLOTS])),
    localeOf: (personId) => personLocale(personId),
    notifyAdmins: async (notice) => {
      const admins = (await ctx.people.members()).filter((m) => m.roles.includes('admin'))
      if (!admins.length) throw new Error('support: the company has no admin to tell that its AI is not ready')
      for (const a of admins) await ctx.people.asPerson(a.id, async () => notificationsOf(ctx).notify(a.id, notice(await personLocale(a.id))))
    },
    isAway: async (personId) => (await presenceOf(ctx).tracker()).get(personId).doNotDisturb,
    createContact: async ({ name, email, why }) => {
      await asOwner(ctx, async () =>
        ctx.registry.execute(
          'contacts.create',
          { name, channels: [{ type: 'email', value: email }], met_how: 'Website support chat', why_relevant: why, stage: 'inbox', via: 'message' },
          await asCompany(ctx),
        ),
      )
    },
    bookingLink: async (bookingPageId) => {
      const { pages } = await run(ctx, 'calendar.booking_pages', {}, bookingPages)
      const page = pages.find((p) => p.id === bookingPageId)
      if (!page) throw new Error(`support: the booking page ${bookingPageId} (rules) is gone`)
      if (!page.active) throw new Error(`support: the booking page ${bookingPageId} (rules) is switched off`)
      return `${await origin()}${page.path}`
    },
    readSources: {
      website: async () => {
        // Cited links are on the website's own domain (site_info), never the console's.
        const info = await publicSite(ctx)
        const links = new Map(info.pages.filter((p) => p.status === 'published').map((p) => [p.slug, p.url]))
        const list = await run(ctx, 'website.list_pages', { visibility: 'public' }, websiteList)
        const docs: SourceDoc[] = []
        for (const p of list) {
          const page = await run(ctx, 'website.get_page', { slug: p.slug }, websitePage)
          const url = links.get(page.slug)
          if (!url) throw new Error(`support: website.site_info has no published link for the public page ${page.slug}`)
          docs.push({ ref: page.slug, title: page.title, url, text: page.body })
        }
        return docs
      },
      drive: async (folderId) => {
        const { items } = await run(ctx, 'drive.list', { folder_id: folderId }, driveList)
        const docs: SourceDoc[] = []
        // Only the folder's own files (the allowlist names one folder, not its subfolders).
        for (const f of items.filter((i) => i.type === 'file')) {
          const read = await run(ctx, 'drive.read', { file_id: f.id }, driveRead)
          // A Drive file is not public: the visitor gets its title, no link.
          docs.push({ ref: f.id, title: f.name, url: null, text: read.content })
        }
        return docs
      },
      wiki: async (slugs) => {
        const docs: SourceDoc[] = []
        for (let i = 0; i < slugs.length; i += 20) {
          const { pages } = await run(ctx, 'brain.wiki_read', { slugs: slugs.slice(i, i + 20) }, wikiRead)
          for (const p of pages) docs.push({ ref: p.slug, title: p.title, url: null, text: p.body })
        }
        return docs
      },
    },
    deskUrl: (conversationId) => `${SUPPORT_PAGE}?c=${encodeURIComponent(conversationId)}`,
  }
}

/** Starts the module's tick (official.ts start); answers the undo for stop(). */
export function startPipeline(ctx: OfficialModuleContext): () => void {
  return backgroundOf(ctx).provideTick(async () => tick(await pipelineDeps()))
}
