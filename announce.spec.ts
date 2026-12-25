import { describe, expect, it } from 'vitest'
import { announcingStore } from './announce'
import { InMemorySupportStore } from './memory-store'
import { conversation, site } from './store-contract'

const AT = new Date('2026-12-25T10:00:00Z')

describe('announcingStore', () => {
  it('says so once per write, after it is stored, and stays quiet on reads', async () => {
    const inner = new InMemorySupportStore()
    const seen: number[] = []
    const store = announcingStore(inner, async () => void seen.push((await inner.conversations({ limit: 10 })).length))
    await store.addSite(site('site_1'))
    const c = await store.addConversation(conversation('site_1'))
    expect(seen).toEqual([0, 1])
    await store.addMessage({ conversationId: c.id, author: 'visitor', personId: null, text: 'Hi', sources: [], decisionIds: [], answers: {}, at: AT })
    await store.updateConversation(c.id, { lastMessageAt: AT })
    expect(seen).toHaveLength(4)
    await store.messages(c.id)
    await store.rules()
    expect(seen).toHaveLength(4)
  })

  it('a write that fails is told to nobody', async () => {
    let told = 0
    const store = announcingStore(new InMemorySupportStore(), async () => void told++)
    await expect(store.updateConversation('00000000-0000-4000-8000-000000000000', { state: 'open' })).rejects.toThrow()
    expect(told).toBe(0)
  })
})
