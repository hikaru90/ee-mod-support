import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Tier, VisitorIdentity } from '../types'

/**
 * Signed identity (plan/phase-support.md §3.1). The company's app server signs
 * `{ userId, email, name, tier, exp }` with the site's secret and hands the token to the widget
 * (`data-identity`). Format: `<base64url(JSON claim)>.<base64url(HMAC-SHA256(secret, first part))>`;
 * `exp` is seconds since the epoch. Anything that does not verify (bad shape, bad signature, expired,
 * unknown tier) is the `visitor` tier: the token is never trusted in part. Never log a token or secret.
 */

export type IdentityClaim = { userId: string; email: string | null; name: string | null; tier: Exclude<Tier, 'visitor'>; exp: number }
export type VerifiedVisitor = { tier: Tier; identity: VisitorIdentity | null }

const ANONYMOUS: VerifiedVisitor = { tier: 'visitor', identity: null }
const MAX_TOKEN = 4096

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const mac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest()

/** Signs a claim (the company's app does this; here for specs and for eigenEnterprise's own app). */
export function signIdentity(claim: IdentityClaim, secret: string): string {
  if (!secret) throw new Error('signIdentity: no secret')
  const body = b64(JSON.stringify(claim))
  return `${body}.${b64(mac(secret, body))}`
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function verifyIdentity(token: string | null | undefined, secret: string, now: Date): VerifiedVisitor {
  if (!secret) throw new Error('verifyIdentity: the site has no secret')
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN) return ANONYMOUS
  const [body, sig, extra] = token.split('.')
  if (!body || !sig || extra !== undefined) return ANONYMOUS
  const want = mac(secret, body)
  const got = Buffer.from(sig, 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return ANONYMOUS
  let claim: Record<string, unknown>
  try {
    claim = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return ANONYMOUS
  }
  if (!claim || typeof claim !== 'object') return ANONYMOUS
  const { userId, email, name, tier, exp } = claim
  if (!str(userId, 200)) return ANONYMOUS
  if (tier !== 'user' && tier !== 'pro') return ANONYMOUS
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= now.getTime()) return ANONYMOUS
  if (email !== null && email !== undefined && !str(email, 320)) return ANONYMOUS
  if (name !== null && name !== undefined && !str(name, 200)) return ANONYMOUS
  return { tier, identity: { userId, email: (email as string | undefined) ?? null, name: (name as string | undefined) ?? null } }
}

// ── The visitor token: opaque, random, issued on first contact; only its hash is stored ─────────

export const VISITOR_HEADER = 'x-ee-visitor'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

export const newVisitorToken = (): string => randomBytes(32).toString('base64url')

/** The visitor's token from the request header, or null when absent or not one of ours in shape. */
export function readVisitorToken(request: Request): string | null {
  const t = request.headers.get(VISITOR_HEADER)
  return t !== null && TOKEN.test(t) ? t : null
}

/** What the store keeps (conversation.visitorSession): a leaked table never lets anyone resume a chat. */
export const visitorSessionOf = (token: string): string => createHash('sha256').update(token).digest('hex')
