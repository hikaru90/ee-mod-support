import type { SupportStore } from './types'

/**
 * The desk stays live (owner 2026-12-25: "I always have to reload the page to check if a new message was
 * sent"): every write that changes what /m/support shows says so once it is stored, wherever it comes
 * from (a visitor, the pipeline, a colleague's button, the CLI), and the open desks read it again.
 */
const DESK_WRITES = [
  'addConversation',
  'updateConversation',
  'addMessage',
  'markMessageFailed',
  'addGap',
  'answerGap',
  'setRules',
  'addSite',
  'updateSite',
  'forgetMember',
] as const satisfies ReadonlyArray<keyof SupportStore>

const writes: ReadonlySet<PropertyKey> = new Set(DESK_WRITES)

export function announcingStore(store: SupportStore, changed: () => Promise<void>): SupportStore {
  return new Proxy(store, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name)
      if (typeof member !== 'function') return member
      const call = member.bind(target) as (...args: unknown[]) => Promise<unknown>
      if (!writes.has(name)) return call
      return async (...args: unknown[]) => {
        const out = await call(...args)
        await changed()
        return out
      }
    },
  })
}
