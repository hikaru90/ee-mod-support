/**
 * The origins a chat gets from the one address a person types ("example.com"): https unless they wrote a
 * scheme, and for a plain domain both with and without www, since a site usually answers on both and the
 * chat opens only on the listed ones. Structure only; the dialog shows the result before it is saved and
 * support.site_create checks it. Null while it is no address yet.
 */
export function websiteOrigins(typed: string): string[] | null {
  const raw = typed.trim()
  if (!raw) return null
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return null
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null
  const local = u.hostname === 'localhost' || /^[\d.]+$/.test(u.hostname)
  if (local) return [u.origin]
  if (!u.hostname.includes('.')) return null
  if (u.hostname.startsWith('www.')) return [u.origin.replace('://www.', '://'), u.origin]
  return u.hostname.split('.').length === 2 ? [u.origin, u.origin.replace('://', '://www.')] : [u.origin]
}
