import type { Locale } from 'eigen-sdk/official'
import { DEFAULT_STYLE, type Site, type Style } from '../types'
import { visitorMessages, visitorStrings } from './messages'

/**
 * The public chat page the widget frames (plan/phase-support.md §3.1): one self-contained HTML
 * document, no core shell, no framework. Visitor and bot text are data: the page script renders every
 * message with textContent, links only http(s) source URLs, and never uses innerHTML. The server puts
 * exactly two things into the HTML: the page config as JSON inside a non-executable script tag
 * (escaped so it can't close the tag) and the nonce. A strict CSP rides in a meta tag, because the
 * host sets the response's Content-Security-Policy header to `frame-ancestors` and replaces any other.
 */

/** `parents`: the origins whose postMessage the page believes (a website's allowed origins, or the verified pass's). */
export type ChatPageInput = { site: Site; parents: readonly string[]; locale: Locale; pageLanguage?: string | null; retentionMonths: number; nonce: string }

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
    "font-src 'self'",
    'img-src https: data:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/**
 * What the chat says in one language: every string, and the bot's name and greeting. A site that still
 * has the ones it started with greets in the visitor's language; the company's own words stay as written.
 */
function textsIn(locale: Locale, s: Style, retentionMonths: number) {
  return {
    strings: visitorStrings(locale, retentionMonths),
    botName: s.botName === DEFAULT_STYLE.botName ? visitorMessages.t('visitor_bot_name', locale) : s.botName,
    greeting: s.greeting === DEFAULT_STYLE.greeting ? visitorMessages.t('visitor_greeting', locale) : s.greeting,
  }
}

export function renderChatPage({ site, parents, locale, pageLanguage, retentionMonths, nonce }: ChatPageInput): string {
  if (!/^[A-Za-z0-9+/=]{16,}$/.test(nonce)) throw new Error('support: the chat page needs a base64 nonce')
  const s = site.style
  const accent = color('accentColor', s.accentColor)
  const bg = color('backgroundColor', s.backgroundColor)
  const fg = color('textColor', s.textColor)
  const radius = Number.isFinite(s.radius) ? Math.max(0, Math.min(32, Math.round(s.radius))) : 16
  const avatar = s.botAvatarUrl && URL_RE.test(s.botAvatarUrl) ? s.botAvatarUrl : null
  const texts = { en: textsIn('en', s, retentionMonths), de: textsIn('de', s, retentionMonths) }
  const config = {
    site: site.id,
    // instances: the chat starts only with a pass from an allowed parent (no anonymous chat there).
    instances: site.kind === 'instances',
    parents,
    texts,
    // The language of the page around the chat (BCP 47): replies are written in it, also where the fixed words only exist in English.
    pageLanguage: pageLanguage ?? locale,
    botAvatarUrl: avatar,
    suggested: s.suggestedQuestions,
  }
  // Inside an eigenEnterprise instance the chat is part of the app (owner 2026-12-23): its own look (APP_CSS),
  // black and white unless the customers channel sets its own accent.
  const app = site.kind === 'instances'
  const appLook = app
    ? APP_CSS + (bg ? '' : 'html,body{background:none}') + (accent ? '' : ':root{--accent:#18181b}:root[data-theme=dark]{--accent:#d0d8e1;--on-accent:#1d2833}')
    : bg
      ? ''
      : // On the dark scheme: no accent of its own = white on black turned round; an accent as text is lightened to stay readable.
        `@media (prefers-color-scheme:dark){${accent ? '.link{color:color-mix(in srgb,var(--accent) 55%,#fff)}' : ':root{--accent:#f4f4f5;--on-accent:#18181b}'}}`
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
<title>${escapeHtml(texts[locale].botName)}</title>
<style nonce="${nonce}">
:root{--accent:#18181b;--on-accent:#fff;--bg:#ffffff;--fg:#1d1d1f;--muted:#6b6b70;--line:#e4e4e7;--bubble:#f2f2f4;--radius:16px;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#18181b;--fg:#f4f4f5;--muted:#a1a1aa;--line:#2e2e33;--bubble:#26262b}}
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
${appLook}
</style>
</head>
<body${app ? ' class="app"' : ''}>
<header>
  <img id="avatar" alt="" hidden>
  <h1 id="title"></h1>
  <button class="icon" id="close" type="button" hidden>&times;</button>
</header>
<main id="log" aria-live="polite"></main>
<div id="typing" aria-live="polite"></div>${app ? MARK : ''}
<div class="bar">
  <button class="link" id="person" type="button" hidden></button>
  <button class="link" id="email-open" type="button" hidden></button>
</div>
<p class="consent" id="email-consent" hidden></p>
<form id="email-form" hidden><input id="email" type="email" autocomplete="email" required><button class="send" type="submit" id="email-save"></button></form>
<form id="composer"><textarea id="text" rows="1" maxlength="4000" required></textarea><button class="send" type="submit" id="send">${app ? SEND_ICON : ''}</button></form>
<script type="application/json" id="cfg">${scriptJson(config)}</script>
<script nonce="${nonce}">${PAGE_SCRIPT}</script>
</body>
</html>`
}

const SEND_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25"/></svg>'

/** The speech bubble in the empty chat's round mark. */
const MARK = '<template id="mark"><span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM8 10h.01M12 10h.01M16 10h.01"/></svg></span></template>'

/**
 * The chat inside an instance looks like the app's own assistant chat (core
 * src/lib/components/assistant/assistant-chat-view.svelte; values from its layout.css): same font, header,
 * empty state, bubbles, buttons and message line. The widget's panel is the ground (this page is
 * see-through) and draws the close button; the message line is exactly 66px high, because the launcher
 * slides into it first (client/widget.js BAR). Theme: the app's, by postMessage, not the system's.
 */
const APP_CSS = `@font-face{font-family:Inter;font-weight:400;font-display:swap;src:url(static/inter-400.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:500 700;font-display:swap;src:url(static/inter-500.woff2) format("woff2")}
:root{--bg:#f2f2f2;--fg:#111;--muted:#5c5c5c;--line:rgba(0,0,0,.08);--soft:#e8e8e8;--card:#fff;--mine:#000;--on-mine:#fff;--button:#f4f4f4;--button-hover:#eee;--rim:inset 0 1.5px 1px #fff,inset 0 0 2px 1px rgba(255,255,255,.45),0 .5px 0 .5px rgba(0,0,0,.12),0 2px 4px rgba(0,0,0,.08);--ink-rim:inset 0 1px 1px rgba(255,255,255,.28),inset 0 0 2px 1px rgba(255,255,255,.07),0 .5px 0 .5px rgba(0,0,0,.35),0 2px 4px rgba(0,0,0,.14);color-scheme:light}
:root[data-theme=dark]{--bg:#1d2833;--fg:#e1e5ea;--muted:#a5abb4;--line:rgba(255,255,255,.09);--soft:#243848;--card:#242f3b;--mine:#293f52;--on-mine:#e1e5ea;--button:#2f3b47;--button-hover:#36434f;--rim:inset 0 1px 1px rgba(255,255,255,.12),0 .5px 0 .5px rgba(0,0,0,.3),0 2px 4px rgba(0,0,0,.2);--ink-rim:0 .5px 0 .5px rgba(0,0,0,.4),0 2px 4px rgba(0,0,0,.2);color-scheme:dark}
.app{font:14px/1.5 Inter,ui-sans-serif,system-ui,sans-serif}
.app header{height:48px;flex:none;padding:0 48px 0 16px;border-color:var(--line)}
.app header h1{font-size:14px;line-height:20px;font-weight:500}
.app #close{display:none}
.app #log{padding:16px;gap:12px;overscroll-behavior:contain}
.app .msg{max-width:100%;padding:4px 0;border-radius:0}
.app .msg.bot,.app .msg.person{background:none}
.app .msg.bot>.who{display:none}
.app .msg.visitor{max-width:85%;padding:10px 16px;border-radius:16px 16px 6px 16px;background:var(--mine);color:var(--on-mine)}
.app #log.empty{align-items:center;justify-content:safe center;gap:6px;padding:16px 24px;text-align:center}
.app .mark{display:flex;align-items:center;justify-content:center;flex:none;width:40px;height:40px;margin-bottom:8px;border-radius:50%;background:var(--accent);color:var(--on-accent)}
.app .mark svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.app .empty .msg{align-self:center;padding:0;font-size:15px;line-height:1.375;font-weight:500}
.app .privacy{padding:0;border:0;font-size:12px;line-height:16px;text-wrap:balance}
.app .chips{flex-direction:column;align-items:center;gap:8px;margin-top:14px}
.app .chip,.app .link{border:0;background:var(--button);color:var(--fg);box-shadow:var(--rim);font-size:12px;line-height:16px;font-weight:500;text-decoration:none}
.app .chip{min-height:32px;padding:8px 14px;border-radius:11px}
.app .link{height:24px;padding:0 10px;border-radius:10px}
.app .chip:hover,.app .link:hover{background:var(--button-hover)}
.app .chip:active,.app .link:active,.app .send:active{transform:translateY(1px)}
.app .note{font-size:12px;line-height:16px}
.app #typing{display:flex;align-items:center;gap:8px;align-self:flex-start;min-height:0;margin:0 16px 8px;padding:4px 12px;border-radius:99px;background:var(--soft);font-size:14px;line-height:20px}
.app #typing:empty{display:none}
.app #typing::before{content:"";width:12px;height:12px;border:1.75px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin 1s linear infinite}
.app .bar{padding:4px 16px 4px;gap:8px}
.app .bar:not(:has(>:not([hidden]))){display:none}
.app .consent{padding:4px 16px 0}
.app form{position:relative;flex:none;padding:8px 12px 12px;border:0}
.app textarea,.app input{height:46px;max-height:166px;padding:10px 50px 10px 16px;border:1px solid var(--line);border-radius:24px;background:var(--card);box-shadow:0 1px 2px rgba(0,0,0,.05);line-height:24px;transition:border-color .15s}
.app textarea:focus-visible,.app input:focus-visible{outline:0;border-color:color-mix(in srgb,var(--fg) 35%,transparent)}
.app textarea::placeholder,.app input::placeholder{color:var(--muted)}
.app .send{position:absolute;right:19px;bottom:19px;height:32px;border-radius:11px;box-shadow:var(--ink-rim)}
.app #email-save{padding:0 14px;font-size:12px;font-weight:500}
.app #email{padding-right:100px}
.app #send{width:32px;padding:0}
.app #send svg{display:block;width:16px;height:16px;margin:auto;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.app #text:placeholder-shown+#send{opacity:.5}
@media (pointer:coarse){.app textarea,.app input{font-size:16px}}
@keyframes spin{to{transform:rotate(1turn)}}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
@media (prefers-reduced-motion:no-preference){
.app .msg,.app .note{animation:rise .3s cubic-bezier(.2,.9,.25,1) both}
:root[data-opening] .app header{animation:rise .3s .34s both}
:root[data-opening] .app #log>*{animation:rise .4s .3s cubic-bezier(.2,.9,.25,1) both}
:root[data-opening] .app .empty>.privacy{animation-delay:.27s}
:root[data-opening] .app .empty>.chips{animation-delay:.23s}
}
`

/**
 * The page's script. Plain ES2020, no imports. Only textContent/setAttribute on elements it creates;
 * links only for http(s) URLs. The visitor token lives in this frame's localStorage (first-party to
 * the instance; partitioned per embedding site by browsers that do). Where storage is blocked it
 * lives in memory for this page view only: the chat still works, it just doesn't resume after a reload.
 */
const PAGE_SCRIPT = String.raw`(() => {
'use strict'
const cfg = JSON.parse(document.getElementById('cfg').textContent)
// The language's own words (cfg.texts); speak() switches them when the page around the chat does.
let T = cfg.texts[document.documentElement.lang]
let S = T.strings
let pageLang = cfg.pageLanguage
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

if (cfg.botAvatarUrl) { $('avatar').src = cfg.botAvatarUrl; $('avatar').hidden = false }
function label() {
  document.title = T.botName
  $('title').textContent = T.botName
  $('close').setAttribute('aria-label', S.visitor_close)
  if (cfg.instances) $('send').setAttribute('aria-label', S.visitor_send)
  else $('send').textContent = S.visitor_send
  $('text').placeholder = S.visitor_placeholder
  $('text').setAttribute('aria-label', S.visitor_placeholder)
  $('person').textContent = S.visitor_talk_to_person
  $('email-open').textContent = S.visitor_email_offer
  $('email').placeholder = S.visitor_email_placeholder
  $('email-save').textContent = S.visitor_email_save
  $('email-consent').textContent = S.visitor_email_consent
  for (const n of log.querySelectorAll('.bot>.who')) n.textContent = T.botName
  if ($('greeting')) $('greeting').lastChild.data = T.greeting
  if ($('privacy')) $('privacy').textContent = S.visitor_privacy
}
label()
/** The page's language changed: the chat's own words follow, what was written stays. */
function speak(lang) {
  pageLang = lang || document.documentElement.lang
  const next = /^de\b/i.test(lang) ? 'de' : 'en'
  if (next === document.documentElement.lang) return
  document.documentElement.lang = next
  T = cfg.texts[next]
  S = T.strings
  label()
}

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
let lastId = null
function addMessage(m) {
  if (m.id && seen.has(m.id)) return
  if (m.id) { seen.add(m.id); lastId = m.id }
  const box = el('div', 'msg ' + (m.author === 'visitor' ? 'visitor' : m.author === 'person' ? 'person' : 'bot'))
  if (m.author !== 'visitor') box.appendChild(el('span', 'who', m.author === 'person' ? (m.authorName || '') : T.botName))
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
  return box
}
function showIntro(hasMessages) {
  if (T.greeting) addMessage({ author: 'bot', text: T.greeting, sources: [] }).id = 'greeting'
  if (hasMessages) return
  if (cfg.instances) {
    // The app's empty state until the first message: the mark, the greeting, the privacy note, the questions.
    log.classList.add('empty')
    log.prepend($('mark').content.cloneNode(true))
  }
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
    const body = { text, language: pageLang }
    if (cfg.instances) body.person = person
    const data = await api('/api/messages', body)
    if (privacyShown) { const p = $('privacy'); if (p) p.remove(); const c = $('chips'); if (c) c.remove(); if (cfg.instances) { log.classList.remove('empty'); log.querySelector('.mark').remove() } privacyShown = false }
    addMessage(data.message)
    conversation = data.conversation
    canTalk = data.canTalkToPerson
    refreshBar()
    $('text').value = ''
    fit()
    if (!streaming) stream()
  } catch (err) { failed(err) } finally { $('send').disabled = false }
}

// Server-sent events over fetch, so the token rides in a header, never in the URL.
async function stream() {
  const ctrl = new AbortController()
  streaming = ctrl
  let ended = false
  try {
    const res = await fetch(base + '/api/events' + q() + (lastId ? '&after=' + encodeURIComponent(lastId) : ''), { headers: { 'x-ee-visitor': token, accept: 'text/event-stream' }, signal: ctrl.signal, credentials: 'omit' })
    // 409: the chat was closed while the connection was down.
    if (res.status === 409) { on({ type: 'closed' }); return }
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

// Inside an instance the message line grows with its text (up to six lines).
function fit() {
  if (!cfg.instances) return
  const t = $('text')
  t.style.height = ''
  t.style.height = Math.min(166, Math.max(46, t.scrollHeight + 2)) + 'px'
}
$('text').addEventListener('input', fit)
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
window.addEventListener('keydown', (ev) => { if (cfg.instances && ev.key === 'Escape' && parentOrigin) window.parent.postMessage({ type: 'ee-support:close' }, parentOrigin) })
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
    if (!d) return
    if (d.type === 'ee-support:lang' && typeof d.lang === 'string') { speak(d.lang); return }
    if (cfg.instances) {
      const root = document.documentElement
      if (d.type === 'ee-support:theme') root.dataset.theme = d.theme === 'dark' ? 'dark' : 'light'
      else if (d.type === 'ee-support:opening') { delete root.dataset.opening; void root.offsetWidth; root.dataset.opening = '' }
      else if (d.type === 'ee-support:shown') { delete root.dataset.opening; if (d.focus) $('text').focus() }
    }
    if (d.type !== 'ee-support:visitor') return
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
