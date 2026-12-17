import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import type { SupportPass } from './pass'

/** Passes as Cloud makes them, for specs (pass.spec.ts, surface.spec.ts). */

export const ISSUER = 'https://cloud.example.com'
export const NOW = new Date('2026-12-17T10:00:00.000Z')
export const nowS = NOW.getTime() / 1000

/** A key pair as Cloud has one; `publicKey` as Cloud publishes it (SPKI DER, base64). */
export function passKeyPair(kid = 'k1') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { kid, privateKey, publicKey, published: { kid, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') } }
}

export const passPayload = (over: Partial<SupportPass> = {}): SupportPass => ({
  v: 1,
  kind: 'ee-support-pass',
  kid: 'k1',
  company: 'co_1',
  companyName: 'Acme',
  box: 'box_1',
  plan: 'pro',
  origins: ['https://acme.eigenenterprise.app'],
  iat: nowS - 60,
  exp: nowS + 7 * 86400,
  ...over,
})

/** Signs a pass the way Cloud does. */
export function signPass(payload: unknown, privateKey: KeyObject): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${body}.${sign(null, Buffer.from(body, 'ascii'), privateKey).toString('base64url')}`
}

