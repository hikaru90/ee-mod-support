import { describe, expect, it } from 'vitest'
import { newVisitorToken, readVisitorToken, visitorSessionOf, VISITOR_HEADER } from './identity'

describe('visitor token', () => {
  it('is random and opaque; only well-formed header tokens are read; the store sees a hash', () => {
    const t = newVisitorToken()
    expect(t).not.toBe(newVisitorToken())
    expect(readVisitorToken(new Request('https://x', { headers: { [VISITOR_HEADER]: t } }))).toBe(t)
    expect(readVisitorToken(new Request('https://x', { headers: { [VISITOR_HEADER]: 'short' } }))).toBeNull()
    expect(readVisitorToken(new Request('https://x'))).toBeNull()
    expect(visitorSessionOf(t)).toMatch(/^[0-9a-f]{64}$/)
    expect(visitorSessionOf(t)).not.toContain(t)
  })
})
