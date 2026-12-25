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
let mailed: unknown[]
let configured: boolean
vi.mock('../live', () => ({ boundSupportContext: () => ctx, supportStore: () => ({}) }))

beforeEach(() => {
  mailed = []
  configured = true
  const base = officialTestContext({
    moduleId: 'support',
    data: { db: (() => (() => {}) as never) as never },
    people: {
      members: async () => [{ id: 'ada', name: 'Ada', roles: ['admin'] }],
      uiLocale: async () => 'en',
      asPerson: (id, fn) => scope.run(id, fn),
    },
    registry: async (tool) => {
      inScope('owner')
      return tool === 'settings.get' ? { company: { name: 'K GmbH', hasLogo: false } } : {}
    },
    llm: {
      chat: (async () => {
        inScope('owner')
        return { choices: [{ message: { content: 'Pro costs 30 euros.' } }], usage: { cost: 0.001 } }
      }) as never,
    },
  })
  ctx = Object.assign(base, {
    company: { ownerId: async () => 'owner' },
    decisions: { decide: async () => (inScope('owner'), { outcome: 'decided', choice: 'calm' }) },
    embeddings: { embed: async (id: string, inputs: string[]) => (inScope(id), inputs.map(() => [1])) },
    aiReadiness: { check: async () => (inScope('owner'), memoryAiReadiness({}).check(['chat'])) },
    hub: { origin: async () => 'https://os.k.de' },
    notifications: { notify: async (_module: string, id: string) => (inScope(id), { added: true }) },
    directory: { members: async () => (inScope(), [{ id: 'ada', name: 'Ada', email: 'ada@k.de', image: null, kind: 'human' }]) },
    mail: { company: { isConfigured: async () => (inScope(), configured), send: async (m: unknown) => (inScope('ada'), mailed.push(m), { id: 'x', status: 'sent', messageId: null }) } },
  }) as never
})

describe('the pipeline’s calls into the core, outside any request', () => {
  it('each runs in the scope of the person it acts for', async () => {
    const { pipelineDeps } = await import('./live')
    const d = await pipelineDeps()
    expect(scope.getStore()).toBeUndefined()
    await expect(d.decide(MOOD, { conversationId: 'c', messageId: 'm', text: 'hi', history: [] })).resolves.toMatchObject({ choice: 'calm' })
    await expect(d.write([{ role: 'user', content: 'x' }])).resolves.toEqual({ text: 'Pro costs 30 euros.', costUsd: 0.001 })
    await expect(d.companyName()).resolves.toBe('K GmbH')
    await expect(d.embed(['x'])).resolves.toEqual([[1]])
    await expect(d.embed(['x'], 'ada')).resolves.toEqual([[1]])
    await expect(d.aiReadiness()).resolves.toMatchObject({ ready: true })
    await expect(d.notify('ada', { key: 'k', title: 't', href: '/m/support' })).resolves.toBeUndefined()
    await expect(d.mailPerson('ada', { subject: 's', text: 't', html: 'h' })).resolves.toBe('sent')
    expect(mailed).toEqual([{ to: 'ada@k.de', subject: 's', text: 't', html: 'h' }])
    configured = false
    await expect(d.mailPerson('ada', { subject: 's', text: 't', html: 'h' })).resolves.toBe('not_set_up')
    expect(mailed).toHaveLength(1)
    await expect(d.createContact({ name: 'V', email: 'v@x.de', why: 'asked' })).resolves.toBeUndefined()
  })
})

describe('the knowledge folder in Drive', () => {
  // Drive refuses with its own error class: no name, a code (ee-mod-drive service.ts DriveError).
  const driveError = (code: string) => Object.assign(new Error('There is no such folder.'), { code })
  const call = { principal: { id: 'ada', kind: 'human', roles: ['admin'] }, requestId: 'r' } as never
  let asked: Array<{ tool: string; input: unknown; as: string }>
  const drive = (answer: (tool: string, input: { folder_id?: string | null }) => unknown) => {
    asked = []
    ;(ctx as { registry: unknown }).registry = {
      execute: async (tool: string, input: { folder_id?: string | null }, as: { principal: { id: string } }) => (asked.push({ tool, input, as: as.principal.id }), answer(tool, input)),
    }
  }

  it('the top level is the person’s own folders and the ones shared with them, once each, no files', async () => {
    const { driveFolders } = await import('./live')
    drive((tool) =>
      tool === 'drive.list'
        ? { folder: null, path: [], items: [{ type: 'folder', id: 'a', name: 'A' }, { type: 'file', id: 'x', name: 'x.md' }] }
        : { items: [{ type: 'folder', id: 'b', name: 'B' }, { type: 'folder', id: 'a', name: 'A' }] },
    )
    expect(await driveFolders(call, null)).toEqual({ folder: null, path: [], folders: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] })
    expect(asked.map((a) => a.as)).toEqual(['ada', 'ada'])
  })

  it('inside a folder: its own files are counted, shared ones are not asked for', async () => {
    const { driveFolders } = await import('./live')
    drive(() => ({ folder: { id: 'a', name: 'A' }, path: [], items: [{ type: 'file', id: 'x', name: 'x.md' }] }))
    expect(await driveFolders(call, 'a')).toEqual({ folder: { id: 'a', name: 'A', files: 1 }, path: [], folders: [] })
    expect(asked).toEqual([{ tool: 'drive.list', input: { folder_id: 'a' }, as: 'ada' }])
  })

  it('a gone folder is a refusal in the picker, and “no” for the owner; any other failure stays one', async () => {
    const { driveFolders, ownerOpensFolder } = await import('./live')
    drive(() => { throw driveError('not_found') })
    await expect(driveFolders(call, 'gone')).rejects.toMatchObject({ name: 'KernelError', code: 'data_not_found', message: 'There is no such folder.' })
    expect(await ownerOpensFolder('gone')).toBe(false)
    expect(asked.at(-1)!.as).toBe('owner')
    drive(() => { throw driveError('upstream') })
    await expect(ownerOpensFolder('a')).rejects.toThrow()
  })
})
