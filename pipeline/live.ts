import { z } from 'zod'
import {
  backgroundOf,
  companyOf,
  decisionsOf,
  embeddingsOf,
  extractChatContent,
  hubServices,
  presenceOf,
  type OfficialModuleContext,
  type RegistryCall,
} from 'eigen-sdk/official'
import { supportFeed } from '../feed'
import { boundSupportContext } from '../live'
import { PgSupportStore } from '../db-store'
import { SUPPORT_MODULE_ID, SUPPORT_PAGE } from '../types'
import type { PipelineDeps, SourceDoc } from './deps'
import { PgPipelineStore } from './store'
import { tick } from './chores'

/**
 * The pipeline's wiring to the SDK (official.ts binds the context; nothing here runs at import).
 *
 *  - Jev: decisionsOf(ctx).decide; the LLM: ctx.llm.chat (task `support.answer`); embeddings:
 *    embeddingsOf(ctx) (task `support.knowledge`). A visitor is nobody's account: model calls are
 *    billed to the company through its owner (companyOf(ctx).ownerId), and fail loud without one.
 *  - Other modules' tools (Website, Drive, Wiki, Contacts, Calendar) through ctx.registry as the owner,
 *    marked via module: the bot itself holds no registry and no rights (plan §2.4, §3.2).
 *  - The feed: the module's process feed (`supportFeed`, feed.ts, visitor-surface stream).
 *  - Do-not-disturb: Messages' presence tracker (presenceOf(ctx)).
 */

const TASK_ANSWER = 'support.answer'
const TASK_KNOWLEDGE = 'support.knowledge'

async function owner(ctx: OfficialModuleContext): Promise<string> {
  const id = await companyOf(ctx).ownerId()
  if (!id) throw new Error('support: the company has no owner to bill the support chat’s AI to')
  return id
}

async function asCompany(ctx: OfficialModuleContext): Promise<RegistryCall> {
  return {
    principal: { id: await owner(ctx), kind: 'human', roles: ['admin'], via: 'module', moduleId: SUPPORT_MODULE_ID },
    requestId: `support-${Date.now().toString(36)}`,
  }
}

const run = async <T>(ctx: OfficialModuleContext, tool: string, input: unknown, shape: z.ZodType<T>): Promise<T> => {
  const out = await ctx.registry.execute(tool, input, await asCompany(ctx))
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

// Shapes as ee-mod-website's tools return them (store.ts WebsitePage; get_page answers the page or null).
const websiteList = z.array(z.object({ slug: z.string(), title: z.string(), kind: z.enum(['page', 'doc']), visibility: z.enum(['private', 'public']) }).passthrough())
const websitePage = z.object({ slug: z.string(), title: z.string(), body: z.string() }).passthrough()
const driveList = z.object({ items: z.array(z.object({ type: z.enum(['file', 'folder']), id: z.string(), name: z.string(), mime: z.string().optional() }).passthrough()) }).passthrough()
const driveRead = z.object({ file: z.object({ id: z.string(), name: z.string() }).passthrough(), content: z.string() }).passthrough()
const wikiRead = z.object({ pages: z.array(z.object({ slug: z.string(), title: z.string(), body: z.string() }).passthrough()) })
// As ee-mod-calendar's calendar.booking_pages returns them (booking.ts BookingPageDto): `active`, and `path` (/book/<slug>).
const bookingPages = z.object({ pages: z.array(z.object({ id: z.string(), path: z.string().min(1), active: z.boolean() }).passthrough()) })

export async function pipelineDeps(): Promise<PipelineDeps> {
  const ctx = boundSupportContext()
  const origin = () => hubServices(ctx).origin()
  return {
    now: () => new Date(),
    store: new PgSupportStore(ctx.data.db()),
    pipeline: new PgPipelineStore(ctx.data.db()),
    decide: async (kind, input) => decisionsOf(ctx).decide(kind, input, { requestedBy: await owner(ctx) }),
    write: async (messages) => {
      const response = await ctx.llm.chat({ userId: await owner(ctx), messages, task: TASK_ANSWER, temperature: 0.2, maxTokens: 700 })
      const text = extractChatContent(response).trim()
      if (!text) throw new Error('support: the model wrote an empty answer')
      return { text, costUsd: costOf(response) }
    },
    embed: async (inputs, billTo) => embeddingsOf(ctx).embed(billTo ?? (await owner(ctx)), inputs, TASK_KNOWLEDGE),
    publish: (conversationId, event) => supportFeed.publish(conversationId, event),
    emit: (type, payload) => ctx.events.emit(type, payload),
    push: (personId, payload) => ctx.push.toPerson(personId, payload),
    isAway: async (personId) => (await presenceOf(ctx).tracker()).get(personId).doNotDisturb,
    createContact: async ({ name, email, why }) => {
      await ctx.registry.execute(
        'contacts.create',
        { name, channels: [{ type: 'email', value: email }], met_how: 'Website support chat', why_relevant: why, stage: 'inbox', via: 'message' },
        await asCompany(ctx),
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
        const list = await run(ctx, 'website.list_pages', { visibility: 'public' }, websiteList)
        const o = await origin()
        const docs: SourceDoc[] = []
        for (const p of list) {
          const page = await run(ctx, 'website.get_page', { slug: p.slug }, websitePage)
          docs.push({ ref: page.slug, title: page.title, url: `${o}/${page.slug === 'index' ? '' : page.slug}`, text: page.body })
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
    deskUrl: (conversationId) => `${SUPPORT_PAGE}?conversation=${encodeURIComponent(conversationId)}`,
  }
}

/** Starts the module's tick (official.ts start); answers the undo for stop(). */
export function startPipeline(ctx: OfficialModuleContext): () => void {
  return backgroundOf(ctx).provideTick(async () => tick(await pipelineDeps()))
}
