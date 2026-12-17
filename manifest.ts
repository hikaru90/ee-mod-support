import type { OfficialModuleManifestFull } from 'eigen-sdk/official'
import { SUPPORT_MODULE_ID, SUPPORT_TOOL_NAMES } from './types'

/**
 * Support (id support; plan/phase-support.md): an official module, off until a company switches it on.
 * Needs no other module to run the desk; the bot's booking link (Calendar) and contacts (Contacts) are
 * reached through their tools when the visitor side comes.
 */
export const supportManifest: OfficialModuleManifestFull = {
  id: SUPPORT_MODULE_ID,
  name: 'Support',
  version: '0.2.0',
  description: 'A chat on your website, answered by AI from what you publish, handed to the person on duty when a paying customer needs one.',
  tools: [...SUPPORT_TOOL_NAMES],
  permissions: { roles: ['admin', 'member'] },
}
