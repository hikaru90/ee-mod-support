import { describe, expect, it } from 'vitest'
import { newVisitorToken, readVisitorToken, signIdentity, verifyIdentity, visitorSessionOf, VISITOR_HEADER } from './identity'

const NOW = new Date('2026-12-14T10:00:00Z')
const exp = NOW.getTime() / 1000 + 600
const SECRET = 'site-secret'

describe('signed identity', () => {
  it('a valid pro claim verifies as pro with its identity', () => {
    const t = signIdentity({ userId: 'u1', email: 'a@k.de', name: 'A', tier: 'pro', exp }, SECRET)
    expect(verifyIdentity(t, SECRET, NOW)).toEqual({ tier: 'pro', identity: { userId: 'u1', email: 'a@k.de', name: 'A' } })
  })

  it('no token, a wrong secret, a tampered claim, an expired claim or a bad tier is a visitor', () => {
    const anon = { tier: 'visitor', identity: null }
    const t = signIdentity({ userId: 'u1', email: null, name: null, tier: 'user', exp }, SECRET)
    expect(verifyIdentity(null, SECRET, NOW)).toEqual(anon)
    expect(verifyIdentity(t, 'other', NOW)).toEqual(anon)
    const [, sig] = t.split('.')
    const forged = `${Buffer.from(JSON.stringify({ userId: 'u1', tier: 'pro', exp })).toString('base64url')}.${sig}`
    expect(verifyIdentity(forged, SECRET, NOW)).toEqual(anon)
    expect(verifyIdentity(signIdentity({ userId: 'u1', email: null, name: null, tier: 'pro', exp: NOW.getTime() / 1000 }, SECRET), SECRET, NOW)).toEqual(anon)
    expect(verifyIdentity(signIdentity({ userId: 'u1', email: null, name: null, tier: 'admin' as 'pro', exp }, SECRET), SECRET, NOW)).toEqual(anon)
    expect(verifyIdentity(`${t}.x`, SECRET, NOW)).toEqual(anon)
    expect(verifyIdentity('garbage', SECRET, NOW)).toEqual(anon)
  })

  it('a site without a secret fails loud', () => {
    expect(() => verifyIdentity('x', '', NOW)).toThrow(/no secret/)
  })
})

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
