import { AsyncLocalStorage } from 'node:async_hooks'
import type { OfficialModuleContext } from 'eigen-sdk/official'
import { memoryAiReadiness, officialTestContext } from 'eigen-sdk/official/test-kernel'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MOOD } from '../decision-kinds'

/**
 * The pipeline runs where the core has no database scope (after the visitor's request, and on the tick).
 * These fakes refuse there exactly as the core does, so a call left outside a person's scope fails here
 * (ee-one, 2026-12-21: no chat was ever answered, and running it outside the request did not help).
 */
const scope = new AsyncLocalStorage<string>()
const inScope = (who?: string): string => {
  const me = scope.getStore()
  if (!me) throw new Error('getDb() was called outside an active request (missing app DB context)')
  if (who && who !== me) throw new Error(`ran as ${me}, not ${who}`)
  return me
}

let ctx: OfficialModuleContext
vi.mock('../live', () => ({ boundSupportContext: () => ctx }))

beforeEach(() => {
  const base = officialTestContext({
    moduleId: 'support',
    data: { db: (() => (() => {}) as never) as never },
    people: {
      members: async () => [{ id: 'ada', name: 'Ada', roles: ['admin'] }],
      uiLocale: async () => 'en',
      asPerson: (id, fn) => scope.run(id, fn),
    },
    registry: async () => {
      inScope('owner')
      return { pages: [{ id: 'bp', title: 'Call', path: '/book/call', active: true }] }
    },
    llm: {
      chat: (async () => {
        inScope('owner')
        return { choices: [{ message: { content: 'Pro costs 30 euros.' } }], usage: { cost: 0.001 } }
      }) as never,
    },
    push: { toPerson: (async (id: string) => void inScope(id)) as never },
  })
  ctx = Object.assign(base, {
    company: { ownerId: async () => 'owner' },
    decisions: { decide: async () => (inScope('owner'), { outcome: 'decided', choice: 'calm' }) },
    embeddings: { embed: async (id: string, inputs: string[]) => (inScope(id), inputs.map(() => [1])) },
    aiReadiness: { check: async () => (inScope('owner'), memoryAiReadiness({}).check(['chat'])) },
    hub: { origin: async () => 'https://os.k.de' },
  }) as never
})

describe('the pipeline’s calls into the core, outside any request', () => {
  it('each runs in the scope of the person it acts for', async () => {
    const { pipelineDeps } = await import('./live')
    const d = await pipelineDeps()
    expect(scope.getStore()).toBeUndefined()
    await expect(d.decide(MOOD, { conversationId: 'c', messageId: 'm', text: 'hi', history: [] })).resolves.toMatchObject({ choice: 'calm' })
    await expect(d.write([{ role: 'user', content: 'x' }])).resolves.toEqual({ text: 'Pro costs 30 euros.', costUsd: 0.001 })
    await expect(d.embed(['x'])).resolves.toEqual([[1]])
    await expect(d.embed(['x'], 'ada')).resolves.toEqual([[1]])
    await expect(d.aiReadiness()).resolves.toMatchObject({ ready: true })
    await expect(d.push('ada', { title: 't', body: 'b' } as never)).resolves.toBeUndefined()
    await expect(d.bookingLink('bp')).resolves.toMatch(/\/book\/call$/)
    await expect(d.createContact({ name: 'V', email: 'v@x.de', why: 'asked' })).resolves.toBeUndefined()
  })
})
