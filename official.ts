// Support as an official module (plan/phase-support.md): built by the core's scripts/module-build into
// modules-dist/support/<version>/ and loaded by the core's module host. Its tables are its own
// (migrations/, schema mod_support, reached through ctx.data.db()); an instances site's passes are
// checked with Cloud's public keys (public/pass.ts). It imports only the SDK. Its pages /m/support and /m/support/settings are
// routes/, clients of its tools. The visitor side is public/ (endpoints + chat page) and client/widget.js.
// The answering pipeline (pipeline/) runs per visitor message (the visitor endpoint calls
// pipeline/index.ts) and its tick (re-runs, pickup pushes, retention, knowledge refresh) runs from start().
import { defineOfficialModule, type OfficialModuleContext } from 'eigen-sdk/official'
import { bindSupport, supportDeps, visitorDeps } from './live'
import { createSupportPublicSurface } from './public/surface'
import { supportManifest } from './manifest'
import { createSupportTools } from './tools'
import { PgPipelineStore } from './pipeline/store'
import { startPipeline } from './pipeline/live'

let stopTick: (() => void) | null = null

export default defineOfficialModule({
  manifest: supportManifest,
  tools: (ctx: OfficialModuleContext) => {
    bindSupport(ctx)
    return createSupportTools(supportDeps)
  },
  // The visitor side (plan §3.1, coreApi 1.1): the widget's chat page and endpoints under /pub/support.
  publicSurface: (ctx: OfficialModuleContext) => {
    bindSupport(ctx)
    return createSupportPublicSurface(visitorDeps)
  },
  start: (ctx: OfficialModuleContext) => {
    bindSupport(ctx)
    stopTick?.()
    stopTick = startPipeline(ctx)
  },
  stop: () => {
    stopTick?.()
    stopTick = null
  },
  lifecycle: {
    // A member left: their duty goes, chats they held wait for us again, their id elsewhere becomes
    // former-member (types.ts forgetMember). A failure throws and blocks the removal (SDK).
    memberRemoved: async (ctx: OfficialModuleContext, { memberId }) => {
      bindSupport(ctx)
      await (await supportDeps()).store.forgetMember(memberId)
      await new PgPipelineStore(ctx.data.db()).forgetMember(memberId)
    },
  },
})
