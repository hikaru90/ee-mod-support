import type { Locale } from 'eigen-sdk/official'
import type { Site } from '../types'
import { visitorStrings } from './messages'

/**
 * The public chat page the widget frames (plan/phase-support.md §3.1): one self-contained HTML
 * document, no core shell, no framework. Visitor and bot text are data: the page script renders every
 * message with textContent, links only http(s) source URLs, and never uses innerHTML. The server puts
 * exactly two things into the HTML: the page config as JSON inside a non-executable script tag
 * (escaped so it can't close the tag) and the nonce. A strict CSP rides in a meta tag, because the
 * host sets the response's Content-Security-Policy header to `frame-ancestors` and replaces any other.
 */

/** `parents`: the origins whose postMessage the page believes (a website's allowed origins, or the verified pass's). */
export type ChatPageInput = { site: Site; parents: readonly string[]; locale: Locale; retentionMonths: number; nonce: string }

const COLOR = /^#[0-9a-fA-F]{3,8}$/
const URL_RE = /^https:\/\/[^\s"'<>]+$/

function color(name: string, v: string | null): string | null {
  if (v === null) return null
  if (!COLOR.test(v)) throw new Error(`support: site style ${name} ${JSON.stringify(v)} is not a #hex colour`)
  return v
}

/** JSON safe inside <script type="application/json">: nothing can close the tag or start a comment. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

export function chatPageCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    'img-src https: data:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

export function renderChatPage({ site, parents, locale, retentionMonths, nonce }: ChatPageInput): string {
  if (!/^[A-Za-z0-9+/=]{16,}$/.test(nonce)) throw new Error('support: the chat page needs a base64 nonce')
  const s = site.style
  const accent = color('accentColor', s.accentColor)
  const bg = color('backgroundColor', s.backgroundColor)
  const fg = color('textColor', s.textColor)
  const radius = Number.isFinite(s.radius) ? Math.max(0, Math.min(32, Math.round(s.radius))) : 16
  const avatar = s.botAvatarUrl && URL_RE.test(s.botAvatarUrl) ? s.botAvatarUrl : null
  const config = {
    site: site.id,
    // instances: the chat starts only with a pass from an allowed parent (no anonymous chat there).
    instances: site.kind === 'instances',
    parents,
    strings: visitorStrings(locale, retentionMonths),
    botName: s.botName,
    botAvatarUrl: avatar,
    greeting: s.greeting,
    suggested: s.suggestedQuestions,
  }
  // Inside an eigenEnterprise instance the chat is black and white like the app (owner 2026-12-23), unless the
  // customers channel sets its own accent.
  const appLook = site.kind === 'instances' && !accent
    ? ':root{--accent:#18181b}@media (prefers-color-scheme:dark){:root{--accent:#f4f4f5;--on-accent:#18181b}}'
    : ''
  // Colours are checked #hex above; null = the neutral scheme (light/dark by prefers-color-scheme).
  const vars = [
    accent ? `--accent:${accent};` : '',
    bg ? `--bg:${bg};` : '',
    fg ? `--fg:${fg};` : '',
    `--radius:${radius}px;`,
  ].join('')
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(chatPageCsp(nonce))}">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(s.botName)}</title>
<style nonce="${nonce}">
:root{--accent:#2f5d50;--on-accent:#fff;--bg:#ffffff;--fg:#1d1d1f;--muted:#6b6b70;--line:#e4e4e7;--bubble:#f2f2f4;--radius:16px;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#18181b;--fg:#f4f4f5;--muted:#a1a1aa;--line:#2e2e33;--bubble:#26262b}}
${appLook}
:root{${vars}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
body{display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line)}
header img{width:28px;height:28px;border-radius:50%;object-fit:cover}
header h1{flex:1;margin:0;font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button{font:inherit;cursor:pointer}
.icon{border:0;background:none;color:var(--muted);font-size:20px;line-height:1;padding:4px 8px;border-radius:8px}
.icon:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px}
.msg{max-width:85%;padding:8px 12px;border-radius:var(--radius);white-space:pre-wrap;overflow-wrap:anywhere}
.msg.bot,.msg.person{align-self:flex-start;background:var(--bubble)}
.msg.visitor{align-self:flex-end;background:var(--accent);color:var(--on-accent)}
.who{display:block;font-size:12px;color:var(--muted);margin-bottom:2px}
.sources{margin-top:6px;font-size:13px;display:flex;flex-direction:column;gap:2px}
.sources a{color:inherit}
.consent{margin:0;padding:0 14px;font-size:12px;color:var(--muted)}
.note{align-self:center;text-align:center;font-size:13px;color:var(--muted);max-width:92%}
.privacy{font-size:12px;color:var(--muted);padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius)}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{border:1px solid var(--line);background:none;color:var(--fg);padding:6px 10px;border-radius:999px;font-size:13px}
#typing{padding:0 14px 6px;font-size:13px;color:var(--muted);min-height:1.2em}
.bar{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 6px}
.link{border:0;background:none;color:var(--accent);padding:2px 0;font-size:13px;text-decoration:underline}
form{display:flex;gap:8px;padding:10px 14px 14px;border-top:1px solid var(--line)}
textarea,input{flex:1;min-width:0;font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:calc(var(--radius) / 1.5);padding:8px 10px;resize:none}
.send{border:0;background:var(--accent);color:var(--on-accent);padding:8px 14px;border-radius:calc(var(--radius) / 1.5)}
.send:disabled{opacity:.5;cursor:default}
[hidden]{display:none!important}
@media (max-width:420px){.msg{max-width:92%}header{padding:10px 12px}#log{padding:12px}}
</style>
</head>
<body>
<header>
  <img id="avatar" alt="" hidden>
  <h1 id="title"></h1>
  <button class="icon" id="close" type="button" hidden>&times;</button>
</header>
<main id="log" aria-live="polite"></main>
<div id="typing" aria-live="polite"></div>
<div class="bar">
  <button class="link" id="person" type="button" hidden></button>
  <button class="link" id="email-open" type="button" hidden></button>
</div>
<p class="consent" id="email-consent" hidden></p>
<form id="email-form" hidden><input id="email" type="email" autocomplete="email" required><button class="send" type="submit" id="email-save"></button></form>
<form id="composer"><textarea id="text" rows="1" maxlength="4000" required></textarea><button class="send" type="submit" id="send"></button></form>
<script type="application/json" id="cfg">${scriptJson(config)}</script>
<script nonce="${nonce}">${PAGE_SCRIPT}</script>
</body>
</html>`
}

/**
 * The page's script. Plain ES2020, no imports. Only textContent/setAttribute on elements it creates;
 * links only for http(s) URLs. The visitor token lives in this frame's localStorage (first-party to
 * the instance; partitioned per embedding site by browsers that do). Where storage is blocked it
 * lives in memory for this page view only: the chat still works, it just doesn't resume after a reload.
 */
const PAGE_SCRIPT = String.raw`(() => {
'use strict'
const cfg = JSON.parse(document.getElementById('cfg').textContent)
const S = cfg.strings
const base = location.pathname.replace(/\/chat$/, '')
let pass = null
let person = null
// Every call names the site; on an instances site also the pass the parent sent (postMessage only).
// lang: the visitor's language, so the API's errors read in it too.
const q = () => '?site=' + encodeURIComponent(cfg.site) + (pass ? '&pass=' + encodeURIComponent(pass) : '') + '&lang=' + encodeURIComponent(document.documentElement.lang)
const KEY = 'ee-support:' + cfg.site
const $ = (id) => document.getElementById(id)
const log = $('log')
let token = null
try { token = localStorage.getItem(KEY) } catch (e) { token = null }
let parentOrigin = null
let conversation = null
let canTalk = false
let streaming = null
let privacyShown = false

$('title').textContent = cfg.botName
if (cfg.botAvatarUrl) { $('avatar').src = cfg.botAvatarUrl; $('avatar').hidden = false }
$('close').setAttribute('aria-label', S.visitor_close)
$('send').textContent = S.visitor_send
$('text').placeholder = S.visitor_placeholder
$('text').setAttribute('aria-label', S.visitor_placeholder)
$('person').textContent = S.visitor_talk_to_person
$('email-open').textContent = S.visitor_email_offer
$('email').placeholder = S.visitor_email_placeholder
$('email-save').textContent = S.visitor_email_save
$('email-consent').textContent = S.visitor_email_consent

function el(tag, cls, text) {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== undefined && text !== null) n.textContent = String(text)
  return n
}
function scroll() { log.scrollTop = log.scrollHeight }
function note(text) { log.appendChild(el('div', 'note', text)); scroll() }
function fill(t, k, v) { return t.split('{' + k + '}').join(v) }
const seen = new Set()
function addMessage(m) {
  if (m.id && seen.has(m.id)) return
  if (m.id) seen.add(m.id)
  const box = el('div', 'msg ' + (m.author === 'visitor' ? 'visitor' : m.author === 'person' ? 'person' : 'bot'))
  if (m.author !== 'visitor') box.appendChild(el('span', 'who', m.author === 'person' ? (m.authorName || '') : cfg.botName))
  box.appendChild(document.createTextNode(m.text))
  const links = (m.sources || []).filter((s) => /^https?:\/\//i.test(s.url))
  if (links.length) {
    const src = el('div', 'sources')
    src.appendChild(el('span', 'who', S.visitor_sources))
    for (const s of links) {
      const a = el('a', null, s.title || s.url)
      a.href = s.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer nofollow'
      src.appendChild(a)
    }
    box.appendChild(src)
  }
  log.appendChild(box)
  scroll()
}
function showIntro(hasMessages) {
  if (cfg.greeting) addMessage({ author: 'bot', text: cfg.greeting, sources: [] })
  if (hasMessages) return
  const p = el('div', 'privacy', S.visitor_privacy)
  p.id = 'privacy'
  log.appendChild(p)
  privacyShown = true
  if (cfg.suggested && cfg.suggested.length) {
    const chips = el('div', 'chips')
    chips.id = 'chips'
    for (const q of cfg.suggested) {
      const b = el('button', 'chip', q)
      b.type = 'button'
      b.addEventListener('click', () => send(q))
      chips.appendChild(b)
    }
    log.appendChild(chips)
  }
}
function refreshBar() {
  $('person').hidden = !(canTalk && conversation)
  $('email-open').hidden = !conversation || !!(conversation && conversation.email)
}

async function api(path, body, method) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers['x-ee-visitor'] = token
  const res = await fetch(base + path + q(), { method: method || 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'omit' })
  let data = null
  try { data = await res.json() } catch (e) { data = null }
  if (!res.ok) {
    const err = new Error((data && data.error) || ('HTTP ' + res.status))
    err.status = res.status
    throw err
  }
  return data
}
function failed(err) {
  console.error('support chat:', err && err.message)
  note(err && err.status === 429 ? S.visitor_rate_limited : err && err.status === 403 ? S.visitor_unavailable : S.visitor_error)
}
// The email form always shows the consent line with it (plan §2.4): leaving an email there is consent.
function showEmailForm(focus) {
  if (conversation && conversation.email) return
  $('email-consent').hidden = false
  $('email-form').hidden = false
  if (focus) $('email').focus()
}
function hideEmailForm() { $('email-consent').hidden = true; $('email-form').hidden = true }
// The chat's state as a note, the same one it shows live: on resume after a reload.
function stateNote() {
  if (!conversation) return
  if (conversation.state === 'with_person' && conversation.personName) note(fill(S.visitor_joined, 'name', conversation.personName))
  else if (conversation.state === 'waiting') note(S.visitor_person_asked)
}

async function start() {
  const data = await api('/api/session', {})
  token = data.visitorToken
  try { localStorage.setItem(KEY, token) } catch (e) { /* storage blocked: this page view only */ }
  conversation = data.conversation
  canTalk = data.canTalkToPerson
  showIntro(data.messages.length > 0)
  for (const m of data.messages) addMessage(m)
  stateNote()
  if (conversation && conversation.emailAsked) showEmailForm(false)
  refreshBar()
  if (conversation) stream()
}

async function send(text) {
  text = String(text || '').trim()
  if (!text) return
  $('send').disabled = true
  try {
    const body = { text, language: navigator.language || null }
    if (cfg.instances) body.person = person
    const data = await api('/api/messages', body)
    if (privacyShown) { const p = $('privacy'); if (p) p.remove(); const c = $('chips'); if (c) c.remove(); privacyShown = false }
    addMessage(data.message)
    conversation = data.conversation
    canTalk = data.canTalkToPerson
    refreshBar()
    $('text').value = ''
    if (!streaming) stream()
  } catch (err) { failed(err) } finally { $('send').disabled = false }
}

// Server-sent events over fetch, so the token rides in a header, never in the URL.
async function stream() {
  const ctrl = new AbortController()
  streaming = ctrl
  let ended = false
  try {
    const res = await fetch(base + '/api/events' + q(), { headers: { 'x-ee-visitor': token, accept: 'text/event-stream' }, signal: ctrl.signal, credentials: 'omit' })
    if (!res.ok || !res.body) throw new Error('events: HTTP ' + res.status)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')
        if (!data) continue
        const e = JSON.parse(data)
        if (on(e) === 'closed') ended = true
      }
    }
  } catch (err) {
    if (ctrl.signal.aborted) return
    console.error('support chat: live updates stopped', err && err.message)
  } finally {
    if (streaming === ctrl) streaming = null
  }
  // The stream ended without the chat closing (a deploy, a dropped connection): reconnect.
  if (!ended && conversation) setTimeout(() => { if (!streaming && conversation) stream() }, 3000)
}

function on(e) {
  switch (e.type) {
    case 'message': $('typing').textContent = ''; addMessage(e); return
    case 'typing': $('typing').textContent = e.on ? S.visitor_typing : ''; return
    case 'person_joined': note(fill(S.visitor_joined, 'name', e.name)); return
    case 'person_left': note(S.visitor_left); return
    case 'ask_email': showEmailForm(false); return
    case 'closed':
      $('typing').textContent = ''
      note(S.visitor_closed)
      conversation = null
      canTalk = false
      refreshBar()
      return 'closed'
  }
}

$('composer').addEventListener('submit', (ev) => { ev.preventDefault(); send($('text').value) })
$('text').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); send($('text').value) } })
$('person').addEventListener('click', async () => {
  $('person').disabled = true
  try { await api('/api/person', {}); note(S.visitor_person_asked) } catch (err) { failed(err) } finally { $('person').disabled = false }
})
$('email-open').addEventListener('click', () => showEmailForm(true))
$('email-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  try {
    const data = await api('/api/email', { email: $('email').value, consent: true })
    conversation = data.conversation
    hideEmailForm()
    note(fill(S.visitor_email_saved, 'email', conversation.email))
    refreshBar()
  } catch (err) { failed(err) }
})
$('close').addEventListener('click', () => { if (parentOrigin) window.parent.postMessage({ type: 'ee-support:close' }, parentOrigin) })

// Framed by the widget: ask the page who is chatting (postMessage, never the URL). Only the direct
// parent on an allowed origin is believed. A website chat is anonymous anyway: not framed, or no
// answer, it starts as a visitor. An instances chat needs the pass (plus the person's name and email,
// as the instance states them) from an allowed parent, or it does not start.
const str = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null)
if (window.parent === window) {
  if (cfg.instances) note(S.visitor_unavailable)
  else start().catch(failed)
} else {
  let started = false
  const go = () => { if (!started) { started = true; start().catch(failed) } }
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || cfg.parents.indexOf(ev.origin) < 0) return
    const d = ev.data
    if (!d || d.type !== 'ee-support:visitor') return
    if (cfg.instances) {
      pass = str(d.pass, 8192)
      if (!pass) { console.error('support chat: the embedding instance sent no pass'); return }
      person = { name: str(d.name, 200), email: str(d.email, 320) }
    }
    parentOrigin = ev.origin
    $('close').hidden = false
    go()
  })
  window.parent.postMessage({ type: 'ee-support:ready' }, '*')
  // The widget answers at once. If no allowed parent ever does: a website chat starts anonymous; an instances chat can't.
  setTimeout(() => {
    if (started) return
    if (cfg.instances) { console.error('support chat: no pass from the embedding instance'); note(S.visitor_unavailable) }
    else go()
  }, 5000)
}
})()`
