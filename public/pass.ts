import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { z } from 'zod'
import { InputProblem, serverMessages, type ServerMessageKey, type ServerParams } from '../server-messages'
import { PASS_PLANS, type PassPlan, type Tier } from '../types'

/**
 * The support pass (plan/phase-support-channels.md §2): a statement signed by eigenEnterprise Cloud
 * that names the hosted company an instance belongs to and its plan. Cloud holds the one Ed25519
 * private key; this module only verifies, with the public keys Cloud publishes at
 * `<issuer>/api/support/pass-keys`. Nothing here is secret.
 *
 * Wire: `<base64url(payload JSON)>.<base64url(Ed25519 signature over the ASCII bytes of the first part)>`,
 * no padding, exactly one dot. A pass that does not verify (shape, unknown kid, signature, kind, v,
 * expired) is refused, never trusted in part. A key fetch that fails throws: the chat can't tell a
 * customer from a stranger then, and says nothing either way.
 */

export const PASS_KIND = 'ee-support-pass'
export const PASS_KEYS_PATH = '/api/support/pass-keys'
/** Keys are kept an hour; an unknown kid refetches, at most once a minute per issuer. */
export const PASS_KEYS_TTL_MS = 60 * 60_000
export const PASS_KEYS_REFETCH_MS = 60_000
const PASS_KEYS_TIMEOUT_MS = 10_000
const MAX_PASS = 8192

const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/

export const passPayloadSchema = z
  .object({
    v: z.literal(1),
    kind: z.literal(PASS_KIND),
    kid: z.string().min(1).max(64),
    company: z.string().min(1).max(200),
    companyName: z.string().min(1).max(200),
    box: z.string().min(1).max(200),
    plan: z.enum(PASS_PLANS),
    origins: z.array(z.string().regex(HTTPS_ORIGIN)).min(1).max(20),
    iat: z.number().int(),
    exp: z.number().int(),
  })
  .strict()

export type SupportPass = z.infer<typeof passPayloadSchema>

/** Why a pass was refused: the English reason (logs) and the key to write it in the reader's language. */
export type PassRefusal = { reason: string; why: { key: ServerMessageKey; params: ServerParams } }
const refusal = (key: ServerMessageKey, params: ServerParams = {}): PassRefusal => ({ reason: serverMessages.t(key, 'en', params), why: { key, params } })

export type PassCheck = { ok: true; pass: SupportPass } | ({ ok: false } & PassRefusal)

/** The key for `kid` from `issuer`, or null when the issuer publishes no such key. Throws when the keys can't be read. */
export type PassKeys = (issuer: string, kid: string) => Promise<KeyObject | null>

/** Plan → tier (plan §2): any paid plan reaches a person; Free gets the AI only. */
export const tierOfPlan = (plan: PassPlan): Exclude<Tier, 'visitor'> => (plan === 'pro' ? 'pro' : 'user')

/** A pass issuer as a site stores it: an https origin, nothing more (`https://cloud.eigenenterprise.app`). */
export function issuerOf(raw: string): string {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new InputProblem('in_issuer', { value: raw })
  }
  if (u.protocol !== 'https:') throw new InputProblem('in_issuer_https', { value: raw })
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password)
    throw new InputProblem('in_issuer_more', { value: raw })
  return u.origin
}

const B64URL = /^[A-Za-z0-9_-]+$/

/** Shape only: the payload, the signed bytes and the signature; a reason when it isn't a pass. */
export function parsePass(token: unknown): { payload: SupportPass; signed: Buffer; signature: Buffer } | PassRefusal {
  if (typeof token !== 'string' || token.length === 0) return refusal('pass_none')
  if (token.length > MAX_PASS) return refusal('pass_too_long')
  const parts = token.split('.')
  if (parts.length !== 2 || !B64URL.test(parts[0]) || !B64URL.test(parts[1])) return refusal('pass_malformed')
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  } catch {
    return refusal('pass_not_json')
  }
  const parsed = passPayloadSchema.safeParse(raw)
  if (!parsed.success) return refusal('pass_not_support', { fields: parsed.error.issues.map((i) => i.path.join('.') || 'payload').join(', ') })
  return { payload: parsed.data, signed: Buffer.from(parts[0], 'ascii'), signature: Buffer.from(parts[1], 'base64url') }
}

/** Verifies a pass against the issuer's keys at `now`. */
export async function verifyPass(token: unknown, issuer: string, keys: PassKeys, now: Date): Promise<PassCheck> {
  const p = parsePass(token)
  if ('reason' in p) return { ok: false, ...p }
  const key = await keys(issuer, p.payload.kid)
  if (!key) return { ok: false, ...refusal('pass_unknown_key', { issuer }) }
  if (p.signature.length !== 64 || !verify(null, p.signed, key, p.signature)) return { ok: false, ...refusal('pass_bad_signature') }
  if (p.payload.exp * 1000 <= now.getTime()) return { ok: false, ...refusal('pass_expired') }
  return { ok: true, pass: p.payload }
}

const keysResponse = z.object({ keys: z.array(z.object({ kid: z.string().min(1).max(64), publicKey: z.string().min(1).max(1000) })).max(20) })

/** Reads `<issuer>/api/support/pass-keys` into Ed25519 public keys by kid. Throws on anything else. */
export async function fetchPassKeys(fetcher: typeof fetch, issuer: string): Promise<Map<string, KeyObject>> {
  const url = `${issuer}${PASS_KEYS_PATH}`
  const res = await fetcher(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PASS_KEYS_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`support: ${url} answered ${res.status}; passes can't be checked`)
  const parsed = keysResponse.safeParse(await res.json())
  if (!parsed.success) throw new Error(`support: ${url} did not answer { keys: [{ kid, publicKey }] }`)
  const out = new Map<string, KeyObject>()
  for (const k of parsed.data.keys) {
    const key = createPublicKey({ key: Buffer.from(k.publicKey, 'base64'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ed25519') throw new Error(`support: ${url} key ${k.kid} is ${key.asymmetricKeyType}, not Ed25519`)
    out.set(k.kid, key)
  }
  return out
}

/**
 * The issuers' keys, cached: an hour per issuer; an unknown kid refetches at once unless the last
 * fetch was less than a minute ago (a forged kid can't make us hammer Cloud). Concurrent misses share
 * one fetch. A failed fetch throws and leaves the cache as it was.
 */
export function cachedPassKeys(deps: { fetch: typeof fetch; now: () => Date }): PassKeys {
  const cache = new Map<string, { keys: Map<string, KeyObject>; at: number }>()
  const inflight = new Map<string, Promise<Map<string, KeyObject>>>()

  const load = (issuer: string): Promise<Map<string, KeyObject>> => {
    const running = inflight.get(issuer)
    if (running) return running
    const p = fetchPassKeys(deps.fetch, issuer)
      .then((keys) => {
        cache.set(issuer, { keys, at: deps.now().getTime() })
        return keys
      })
      .finally(() => inflight.delete(issuer))
    inflight.set(issuer, p)
    return p
  }

  return async (issuer, kid) => {
    const now = deps.now().getTime()
    const hit = cache.get(issuer)
    if (!hit || now - hit.at >= PASS_KEYS_TTL_MS) return (await load(issuer)).get(kid) ?? null
    const key = hit.keys.get(kid)
    if (key) return key
    if (now - hit.at < PASS_KEYS_REFETCH_MS) return null
    return (await load(issuer)).get(kid) ?? null
  }
}
