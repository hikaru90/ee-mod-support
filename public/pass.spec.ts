import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { cachedPassKeys, issuerOf, parsePass, PASS_KEYS_REFETCH_MS, PASS_KEYS_TTL_MS, tierOfPlan, verifyPass, type PassKeys } from './pass'
import { ISSUER, NOW, nowS, passKeyPair, passPayload, signPass } from './pass-fixtures'

const keysOf = (pairs: Array<{ kid: string; publicKey: KeyObject }>): PassKeys => async (issuer, kid) =>
  issuer === ISSUER ? (pairs.find((p) => p.kid === kid)?.publicKey ?? null) : null

describe('verifyPass', () => {
  const k1 = passKeyPair('k1')
  const keys = keysOf([k1])

  it('a pass signed by the issuer, not expired, verifies to its payload', async () => {
    const payload = passPayload()
    expect(await verifyPass(signPass(payload, k1.privateKey), ISSUER, keys, NOW)).toEqual({ ok: true, pass: payload })
  })

  it('refuses: no pass, bad shape, another key, a tampered payload, an unknown kid, expired, wrong kind or version, extra fields', async () => {
    const refused = async (token: unknown, reason: RegExp) => {
      const out = await verifyPass(token, ISSUER, keys, NOW)
      expect(out.ok).toBe(false)
      expect(!out.ok && out.reason).toMatch(reason)
    }
    await refused(null, /no pass/)
    await refused('garbage', /two base64url parts/)
    await refused('a.b.c', /two base64url parts/)
    const other = passKeyPair('k1')
    await refused(signPass(passPayload(), other.privateKey), /does not verify/)
    const good = signPass(passPayload(), k1.privateKey)
    const forgedBody = Buffer.from(JSON.stringify(passPayload({ plan: 'pro', company: 'co_2' }))).toString('base64url')
    await refused(`${forgedBody}.${good.split('.')[1]}`, /does not verify/)
    await refused(signPass(passPayload({ kid: 'k9' }), k1.privateKey), /does not publish/)
    await refused(signPass(passPayload({ exp: nowS }), k1.privateKey), /expired/)
    await refused(signPass({ ...passPayload(), kind: 'other' }, k1.privateKey), /not a support pass/)
    await refused(signPass({ ...passPayload(), v: 2 }, k1.privateKey), /not a support pass/)
    await refused(signPass({ ...passPayload(), tier: 'pro' }, k1.privateKey), /not a support pass/)
    await refused(signPass(passPayload({ origins: ['http://acme.de'] }), k1.privateKey), /not a support pass/)
    await refused(signPass(passPayload({ origins: [] }), k1.privateKey), /not a support pass/)
    // Another issuer publishes no such key.
    expect((await verifyPass(good, 'https://evil.example.com', keys, NOW)).ok).toBe(false)
  })

  it('parsePass reads the payload without trusting it', () => {
    const p = parsePass(signPass(passPayload(), k1.privateKey))
    expect('payload' in p && p.payload.companyName).toBe('Acme')
  })
})

describe('pass plumbing', () => {
  it('plan → tier: pro reaches a person, free is a user', () => {
    expect(tierOfPlan('pro')).toBe('pro')
    expect(tierOfPlan('free')).toBe('user')
  })

  it('issuerOf: an https origin only', () => {
    expect(issuerOf(' https://Cloud.Example.com/ ')).toBe('https://cloud.example.com')
    expect(() => issuerOf('http://cloud.example.com')).toThrow(/https/)
    expect(() => issuerOf('https://cloud.example.com/api')).toThrow(/more than an origin/)
    expect(() => issuerOf('cloud')).toThrow(/not an origin/)
  })
})

describe('cachedPassKeys', () => {
  function setup(answer: () => Response) {
    let now = NOW.getTime()
    const calls: string[] = []
    const fetcher = (async (url: string) => {
      calls.push(String(url))
      return answer()
    }) as unknown as typeof fetch
    const keys = cachedPassKeys({ fetch: fetcher, now: () => new Date(now) })
    return { keys, calls, tick: (ms: number) => (now += ms) }
  }
  const k1 = passKeyPair('k1')
  const okKeys = () => Response.json({ keys: [k1.published] })

  it('fetches <issuer>/api/support/pass-keys once and keeps the keys an hour', async () => {
    const { keys, calls, tick } = setup(okKeys)
    expect(await keys(ISSUER, 'k1')).not.toBeNull()
    expect(await keys(ISSUER, 'k1')).not.toBeNull()
    expect(calls).toEqual([`${ISSUER}/api/support/pass-keys`])
    tick(PASS_KEYS_TTL_MS)
    await keys(ISSUER, 'k1')
    expect(calls).toHaveLength(2)
  })

  it('an unknown kid refetches, but at most once a minute', async () => {
    const { keys, calls, tick } = setup(okKeys)
    await keys(ISSUER, 'k1')
    expect(await keys(ISSUER, 'k9')).toBeNull()
    expect(calls).toHaveLength(1)
    tick(PASS_KEYS_REFETCH_MS)
    expect(await keys(ISSUER, 'k9')).toBeNull()
    expect(calls).toHaveLength(2)
  })

  it('a failing or wrong answer throws (loud), and the next call tries again', async () => {
    const { keys, calls } = setup(() => new Response('nope', { status: 503 }))
    await expect(keys(ISSUER, 'k1')).rejects.toThrow(/answered 503/)
    await expect(keys(ISSUER, 'k1')).rejects.toThrow(/answered 503/)
    expect(calls).toHaveLength(2)
    const bad = setup(() => Response.json({ nope: true }))
    await expect(bad.keys(ISSUER, 'k1')).rejects.toThrow(/did not answer/)
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const notEd = setup(() => Response.json({ keys: [{ kid: 'k1', publicKey: rsa }] }))
    await expect(notEd.keys(ISSUER, 'k1')).rejects.toThrow(/not Ed25519/)
  })
})
