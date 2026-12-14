import { describe, expect, it, vi } from 'vitest'
import { createMemoryFeed, type VisitorEvent } from './feed'

describe('memory feed', () => {
  it('delivers to the subscribers of that conversation only, until they unsubscribe', async () => {
    const feed = createMemoryFeed()
    const a: VisitorEvent[] = []
    const b: VisitorEvent[] = []
    const offA = feed.subscribe('c1', (e) => a.push(e))
    feed.subscribe('c2', (e) => b.push(e))
    await feed.publish('c1', { type: 'typing', on: true })
    offA()
    await feed.publish('c1', { type: 'closed' })
    expect(a).toEqual([{ type: 'typing', on: true }])
    expect(b).toEqual([])
  })

  it('a failing listener is logged and the others still get the event', async () => {
    const feed = createMemoryFeed()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const got: VisitorEvent[] = []
    feed.subscribe('c', () => {
      throw new Error('boom')
    })
    feed.subscribe('c', (e) => got.push(e))
    await feed.publish('c', { type: 'person_left' })
    expect(got).toEqual([{ type: 'person_left' }])
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })
})
