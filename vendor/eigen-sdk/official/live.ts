import type { OfficialModuleContext } from './module'

/**
 * Live pages (coreApi 1.25.0): a module says that what it shows changed, and every open page of it that
 * asked to stay live reads its data again at once. No content travels: each page runs its own load, as
 * the person looking at it.
 *
 *   // where the module stored something
 *   await liveOf(ctx).changed()
 *   // the page's load
 *   export const load = (async ({ depends }) => { depends(liveDependency('<module id>')); … })
 *
 * Call it after the change is stored. It never throws. The core's module host injects the service as
 * `ctx.live`; `liveOf(ctx)` binds it to the module and fails loud where no host injected one.
 */
export type ModuleLive = { changed(): Promise<void> }

/** What the core's module host injects: the same, with the module named. */
export type HostLive = { changed(moduleId: string): Promise<void> }

/** What the host adds to a module's context for this service. */
export type WithLive = { live: HostLive }

/** The live channel's topic of a module. */
export const moduleLiveTopic = (moduleId: string): string => `module:${moduleId}`

/** What a page's load names with `depends` to be read again when the module says something changed. */
export const liveDependency = (moduleId: string): `live:${string}` => `live:${moduleLiveTopic(moduleId)}`

/** The live pages of this module's context; throws when the host injected none. */
export function liveOf(ctx: OfficialModuleContext): ModuleLive {
  const s = (ctx as OfficialModuleContext & Partial<WithLive>).live
  if (!s) throw new Error(`module ${ctx.moduleId}: its context has no live service (the core's module host injects ctx.live)`)
  return { changed: () => s.changed(ctx.moduleId) }
}
