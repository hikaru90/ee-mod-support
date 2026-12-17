/*!
 * eigenEnterprise Support widget loader (plan/phase-support.md §3.1). One line on any website:
 *   <script src="https://<instance>/pub/support/static/widget.js" data-site="site_…" async></script>
 * An eigenEnterprise instance gives the pass Cloud signed for it and the signed-in person instead, and
 * no site (the pass goes to the support instance's one customers channel, plan/phase-support-channels.md §3):
 *   … data-pass="<pass>" data-name="<name>" data-email="<email>" …
 * Draws a launcher in a shadow root (the page's CSS can't reach it) and opens the chat in an iframe
 * served by the instance (the page's JS can't read it). The pass rides in the frame's and the look's
 * URL (the server checks it to know who may frame the chat; it is a signed statement, not a secret);
 * the chat itself takes the pass, name and email only by postMessage, only to the instance's origin.
 * No framework, no dependencies.
 */
;(function () {
  'use strict'
  var script = document.currentScript
  if (!script) throw new Error('support widget: load it with a plain <script src> tag (document.currentScript is missing)')
  var site = script.getAttribute('data-site') || null
  var pass = script.getAttribute('data-pass') || null
  if (!site && !pass) throw new Error('support widget: the script tag needs data-site="site_…" (or, from an eigenEnterprise instance, data-pass)')
  var name = script.getAttribute('data-name') || null
  var email = script.getAttribute('data-email') || null
  var instance = new URL(script.src).origin
  var base = instance + '/pub/support'
  var params = []
  if (site) params.push('site=' + encodeURIComponent(site))
  if (pass) params.push('pass=' + encodeURIComponent(pass))
  var qs = '?' + params.join('&')
  if (window.__eeSupportWidget) return
  window.__eeSupportWidget = true

  var ICONS = {
    chat: 'M4 5h16v11H8l-4 4z',
    help: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 13.5a1.1 1.1 0 110 2.2 1.1 1.1 0 010-2.2zM12 6.5a3.2 3.2 0 00-3.2 3.2h2a1.2 1.2 0 112.4 0c0 1.2-2.2 1.3-2.2 3.6h2c0-1.6 2.2-1.9 2.2-3.6A3.2 3.2 0 0012 6.5z',
    sparkle: 'M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z',
  }
  var HEX = /^#[0-9a-fA-F]{3,8}$/

  var host = document.createElement('div')
  host.setAttribute('data-ee-support', '')
  var root = host.attachShadow({ mode: 'closed' })
  var style = document.createElement('style')
  var button = document.createElement('button')
  var frameBox = document.createElement('div')
  var frame = null
  button.type = 'button'
  button.className = 'launcher'
  button.setAttribute('aria-expanded', 'false')
  frameBox.className = 'panel'
  frameBox.hidden = true
  root.appendChild(style)
  root.appendChild(frameBox)
  root.appendChild(button)

  function draw(look) {
    var accent = look.accentColor && HEX.test(look.accentColor) ? look.accentColor : '#2f5d50'
    var radius = Math.max(0, Math.min(32, Number(look.radius) || 16))
    var side = look.position === 'bottom-left' ? 'left' : 'right'
    style.textContent =
      ':host{all:initial}' +
      '.launcher{position:fixed;bottom:20px;' + side + ':20px;z-index:2147483646;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:' + accent + ';color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 20px rgba(0,0,0,.2)}' +
      '.launcher:focus-visible{outline:3px solid ' + accent + ';outline-offset:3px}' +
      '.launcher svg{width:26px;height:26px;fill:currentColor}' +
      '.panel{position:fixed;bottom:88px;' + side + ':20px;z-index:2147483647;width:380px;height:min(600px,calc(100vh - 110px));border-radius:' + radius + 'px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.25);background:#fff}' +
      '.panel[hidden]{display:none}' +
      '.panel iframe{border:0;width:100%;height:100%;display:block}' +
      '@media (max-width:480px){.panel{left:0;right:0;bottom:0;width:100%;height:100%;border-radius:0}}'
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', ICONS[look.launcherIcon] || ICONS.chat)
    svg.appendChild(path)
    while (button.firstChild) button.removeChild(button.firstChild)
    button.appendChild(svg)
    button.setAttribute('aria-label', String(look.botName || 'Chat'))
  }

  function open() {
    if (!frame) {
      frame = document.createElement('iframe')
      var lang = document.documentElement.lang || navigator.language || ''
      frame.src = base + '/chat' + qs + '&lang=' + encodeURIComponent(lang)
      frame.title = button.getAttribute('aria-label') || 'Chat'
      frame.setAttribute('allow', 'clipboard-write')
      frameBox.appendChild(frame)
    }
    frameBox.hidden = false
    button.setAttribute('aria-expanded', 'true')
  }
  function close() {
    frameBox.hidden = true
    button.setAttribute('aria-expanded', 'false')
    button.focus()
  }
  button.addEventListener('click', function () {
    if (frameBox.hidden) open()
    else close()
  })

  // Only the chat frame, on the instance's origin, is answered; the pass and the person go only there.
  window.addEventListener('message', function (ev) {
    if (!frame || ev.source !== frame.contentWindow || ev.origin !== instance) return
    var d = ev.data
    if (!d || typeof d.type !== 'string') return
    if (d.type === 'ee-support:ready') frame.contentWindow.postMessage({ type: 'ee-support:visitor', pass: pass, name: name, email: email }, instance)
    else if (d.type === 'ee-support:close') close()
  })

  fetch(base + '/api/look' + qs, { credentials: 'omit' })
    .then(function (res) {
      if (!res.ok) throw new Error('support widget: ' + (site ? 'site ' + site : 'the customers channel') + ' answered ' + res.status + ' (is this page’s origin in the site’s allowed origins, or is the pass missing or expired?)')
      return res.json()
    })
    .then(function (look) {
      draw(look)
      ;(document.body || document.documentElement).appendChild(host)
    })
    .catch(function (err) {
      console.error(err)
    })
})()
