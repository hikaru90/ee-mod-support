import { createHash, randomBytes } from 'node:crypto'

/**
 * The visitor token: opaque, random, issued on first contact; only its hash is stored. Who a visitor
 * is beyond that comes from a Cloud-signed pass on an `instances` site (pass.ts); a website visitor is
 * always anonymous (plan/phase-support-channels.md §1). Never log a token.
 */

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
