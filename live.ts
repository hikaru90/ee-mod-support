import type { SupportDeps } from './tools'
import type { VisitorDeps } from './public/surface'
import { newVisitorToken } from './public/identity'
import { cachedPassKeys } from './public/pass'
// The pipeline stream implements the default export (pipeline/index.ts, the agreed interface).
import onVisitorMessage, { onVisitorConsent } from './pipeline'
import { randomBytes } from 'node:crypto'
import { aiReadinessOf, backgroundOf, hubServices, liveOf, type OfficialModuleContext } from 'eigen-sdk/official'
import { announcingStore } from './announce'
import { PgSupportStore } from './db-store'
import { SUPPORT_AI_SLOTS, type SupportStore } from './types'
import { supportFeed } from './feed'
import { knowledgeDue } from './pipeline/chores'
import { fileDeskAnswer } from './pipeline/desk-answers'
import { PgPipelineStore } from './pipeline/store'
import { brandColors, driveFolders, emailSenders, ownerOpensFolder, pipelineDeps, sendMailAs } from './pipeline/live'

/**
 * The running module's wiring: official.ts binds the module context on every load (tools and
 * lifecycle), before anything can use it. All through the SDK context the core's module host injects:
 *  - store: the module's own tables on its own role (`ctx.data.db()`, asked where the query runs);
 *  - pass keys: Cloud's public keys for an `instances` site's passes, fetched with Node's fetch from
 *    `<passIssuer>/api/support/pass-keys` (an official module runs in the core's process, like
 *    search-console reaching Google) and cached once per process (public/pass.ts);
 *  - events: `ctx.events.emit` (types declared in published/shell.ts);
 *  - people: the company's members (names, and duty must name members);
 *  - desk answers: the module's own knowledge (pipeline/desk-answers.ts), embedded as the person filing;
 *  - other modules (pipeline/live.ts): the Email module's senders
 *    and email.send_mail (as the person replying), the active Brand visual set's colours.
 */

let bound: OfficialModuleContext | null = null

/** One cache for the process: visitorDeps() runs per request. */
const passKeys = cachedPassKeys({ fetch: (input, init) => fetch(input, init), now: () => new Date() })

export function bindSupport(ctx: OfficialModuleContext): void {
  bound = ctx
}

/** The bound context, for the pipeline's wiring (pipeline/live.ts). */
export function boundSupportContext(): OfficialModuleContext {
  return wired()
}

function wired(): OfficialModuleContext {
  if (!bound) throw new Error('support: the module context is not bound (official.ts binds it when the module loads)')
  return bound
}

/** The module's store; the open desks follow what is written through it (announce.ts). */
export const supportStore = (ctx: OfficialModuleContext): SupportStore => announcingStore(new PgSupportStore(ctx.data.db()), () => liveOf(ctx).changed())

export async function supportDeps(): Promise<SupportDeps> {
  const ctx = wired()
  return {
    now: () => new Date(),
    store: supportStore(ctx),
    emit: (type, payload) => ctx.events.emit(type, payload),
    // Public (the widget line's data-site): random, unguessable enough to keep sites apart, not a secret.
    newSiteId: () => `site_${randomBytes(9).toString('base64url')}`,
    members: () => ctx.people.members(),
    feed: supportFeed,
    fileDeskAnswer: async (call, input) => fileDeskAnswer(await pipelineDeps(), { ...input, filedBy: call.principal.id }),
    knowledgeChanged: () => knowledgeDue(new PgPipelineStore(ctx.data.db())),
    installOrigin: () => hubServices(ctx).origin(),
    driveFolders,
    ownerOpensFolder,
    senders: emailSenders,
    sendMail: sendMailAs,
    aiReadiness: () => aiReadinessOf(ctx).check([...SUPPORT_AI_SLOTS]),
  }
}

/** The public visitor surface's wiring (public/surface.ts): the same store and feed, Cloud's pass keys, no registry. */
export async function visitorDeps(): Promise<VisitorDeps> {
  const d = await supportDeps()
  // The answer and the consent's contact run after the visitor's request has returned (public/surface.ts
  // runPipeline), when the core's per-request database scope is gone: outside it, as the SDK asks
  // (ee-one 2026-12-21: "getDb() was called outside an active request" — no chat was ever answered).
  const background = backgroundOf(wired())
  return {
    now: d.now,
    store: d.store,
    emit: d.emit,
    passKeys,
    members: d.members,
    feed: d.feed,
    onVisitorMessage: (input) => background.outsideRequest(() => onVisitorMessage(input)),
    onConsent: (conversationId) => background.outsideRequest(() => onVisitorConsent(conversationId)),
    brandColors,
    newVisitorToken,
  }
}
