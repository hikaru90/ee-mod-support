// Support as an official module (plan/phase-support.md): built by the core's scripts/module-build into
// modules-dist/support/<version>/ and loaded by the core's module host. Its tables are its own
// (migrations/, schema mod_support, reached through ctx.data.db()); site secrets are sealed by the
// host (secretsOf(ctx)). It imports only the SDK. Its pages /m/support and /m/support/settings are
// routes/, clients of its tools. No background work yet: the visitor side (widget, answering,
// escalation pushes, retention) comes with the core's visitor surface (plan §7).
import { defineOfficialModule, type OfficialModuleContext } from 'eigen-sdk/official'
import { bindSupport, supportDeps } from './live'
import { supportManifest } from './manifest'
import { createSupportTools } from './tools'

export default defineOfficialModule({
  manifest: supportManifest,
  tools: (ctx: OfficialModuleContext) => {
    bindSupport(ctx)
    return createSupportTools(supportDeps)
  },
  lifecycle: {
    // A member left: their duty goes, chats they held wait for us again, their id elsewhere becomes
    // former-member (types.ts forgetMember). A failure throws and blocks the removal (SDK).
    memberRemoved: async (ctx: OfficialModuleContext, { memberId }) => {
      bindSupport(ctx)
      await (await supportDeps()).store.forgetMember(memberId)
    },
  },
})
