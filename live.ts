import type { SupportDeps } from './tools'
import type { VisitorDeps } from './public/surface'
import { newVisitorToken } from './public/identity'
// The pipeline stream implements the default export (pipeline/index.ts, the agreed interface).
import onVisitorMessage, { onVisitorConsent } from './pipeline'
import { randomBytes } from 'node:crypto'
import { secretsOf, type OfficialModuleContext } from 'eigen-sdk/official'
import { PgSupportStore } from './db-store'
import { supportFeed } from './feed'
import { fileDeskAnswer } from './pipeline/desk-answers'
import { brandColors, emailSenders, ownerBookingPages, pipelineDeps, sendMailAs } from './pipeline/live'
import { SITE_SECRET_NAME, SUPPORT_MODULE_ID } from './types'

/**
 * The running module's wiring: official.ts binds the module context on every load (tools and
 * lifecycle), before anything can use it. All through the SDK context the core's module host injects:
 *  - store: the module's own tables on its own role (`ctx.data.db()`, asked where the query runs);
 *  - secrets: the host seal (`secretsOf(ctx)`); a site's secret is stored sealed, opened only to reveal;
 *  - events: `ctx.events.emit` (types declared in published/shell.ts);
 *  - people: the company's members (names, and duty must name members);
 *  - desk answers: the module's own knowledge (pipeline/desk-answers.ts), embedded as the person filing;
 *  - other modules (pipeline/live.ts): the owner's booking pages (Calendar), the Email module's senders
 *    and email.send_mail (as the person replying), the active Brand visual set's colours.
 */

let bound: OfficialModuleContext | null = null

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

export async function supportDeps(): Promise<SupportDeps> {
  const ctx = wired()
  const sealer = () => secretsOf(ctx).sealer(SUPPORT_MODULE_ID)
  return {
    now: () => new Date(),
    store: new PgSupportStore(ctx.data.db()),
    emit: (type, payload) => ctx.events.emit(type, payload),
    sealSecret: async (siteId, secret) => (await sealer()).seal(SITE_SECRET_NAME(siteId), secret),
    openSecret: async (siteId, sealed) => (await sealer()).open(SITE_SECRET_NAME(siteId), sealed),
    newSecret: () => randomBytes(32).toString('base64url'),
    // Public (the widget line's data-site): random, unguessable enough to keep sites apart, not a secret.
    newSiteId: () => `site_${randomBytes(9).toString('base64url')}`,
    members: () => ctx.people.members(),
    feed: supportFeed,
    fileDeskAnswer: async (call, input) => fileDeskAnswer(await pipelineDeps(), { ...input, filedBy: call.principal.id }),
    bookingPages: ownerBookingPages,
    senders: emailSenders,
    sendMail: sendMailAs,
  }
}

/** The public visitor surface's wiring (public/surface.ts): the same store, seal and feed, no registry. */
export async function visitorDeps(): Promise<VisitorDeps> {
  const d = await supportDeps()
  return {
    now: d.now,
    store: d.store,
    emit: d.emit,
    openSecret: d.openSecret,
    members: d.members,
    feed: d.feed,
    onVisitorMessage,
    onConsent: onVisitorConsent,
    brandColors,
    newVisitorToken,
  }
}
