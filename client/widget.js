/*!
 * eigenEnterprise Support widget loader (plan/phase-support.md §3.1). One line on any website:
 *   <script src="https://<instance>/pub/support/static/widget.js" data-site="site_…" async></script>
 * An eigenEnterprise instance gives the pass Cloud signed for it and the signed-in person instead, and
 * no site (the pass goes to the support instance's one customers channel, plan/phase-support-channels.md §3):
 *   … data-pass="<pass>" data-name="<name>" data-email="<email>" …
 * In an instance (data-pass) the launcher and the open chat's header can be dragged anywhere; the place is
 * remembered per browser. With data-launcher="menu" the page has its own entry for phones (below 768px):
 * no launcher is drawn there and the chat fills the screen. The page and the widget talk by window events:
 *   ee-support:available  widget → page: the chat can be opened now (never sent when the look was refused)
 *   ee-support:open       page → widget: open the chat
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
  var movable = !!pass
  var menuOnPhones = script.getAttribute('data-launcher') === 'menu'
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
  /** Where the chat fills the screen: small phones; with the page's own entry, everywhere its menu is a drawer. */
  var FULL = menuOnPhones ? '(max-width:767.98px)' : '(max-width:480px)'

  var host = document.createElement('div')
  host.setAttribute('data-ee-support', '')
  var root = host.attachShadow({ mode: 'closed' })
  var style = document.createElement('style')
  var button = document.createElement('button')
  var frameBox = document.createElement('div')
  var grip = document.createElement('div')
  var frame = null
  button.type = 'button'
  button.className = 'launcher'
  button.setAttribute('aria-expanded', 'false')
  frameBox.className = 'panel'
  frameBox.hidden = true
  grip.className = 'grip'
  if (movable) frameBox.appendChild(grip)
  root.appendChild(style)
  root.appendChild(frameBox)
  root.appendChild(button)

  // In an instance the launcher is a small speech bubble of white glass, no disc and no brand colour
  // (owner 2026-12-23): a soft shadow, the glass (blurs the page behind it), then its rim and three dots.
  var SHAPE = 'M36 1H12C4 1 1 4 1 12V22C1 30 4 33 12 33H32L37 38Q38.4 39.2 38.4 37.4V32.8C44.4 32 47 29 47 22V12C47 4 44 1 36 1Z'
  var GLASS_CSS =
    '.launcher{width:48px;height:48px;border-radius:14px;background:none;box-shadow:none;touch-action:none}' +
    '.launcher:focus-visible{outline-color:#71717a;outline-offset:0}' +
    '.launcher svg,.glass{position:absolute;left:0;top:4px;width:48px;height:40px;overflow:visible}' +
    '.launcher .shadow{top:7px;fill:#000;opacity:.24;filter:blur(5px)}' +
    '.glass{clip-path:path("' + SHAPE + '");background:linear-gradient(160deg,rgba(255,255,255,.92),rgba(255,255,255,.7));-webkit-backdrop-filter:blur(7px) saturate(1.5);backdrop-filter:blur(7px) saturate(1.5);transition:background-color .15s}' +
    '.launcher:hover .glass{background-color:rgba(255,255,255,.6)}' +
    '.launcher .rim{fill:none;stroke:url(#ee-rim);stroke-width:1}' +
    '.launcher .rim circle{fill:#27272a;stroke:none}' +
    '.panel{bottom:80px}' +
    '@media (prefers-color-scheme:dark){.panel{background:#18181b}}' +
    '.dragging,.dragging .grip{cursor:grabbing}'
  function svg(parent, attrs, children) {
    var NS = 'http://www.w3.org/2000/svg'
    function make(tag, a, kids) {
      var n = document.createElementNS(NS, tag)
      for (var k in a) n.setAttribute(k, a[k])
      ;(kids || []).forEach(function (c) {
        n.appendChild(make(c[0], c[1], c[2]))
      })
      return n
    }
    attrs['aria-hidden'] = 'true'
    parent.appendChild(make('svg', attrs, children))
  }
  function glassBubble() {
    svg(button, { viewBox: '0 0 48 40', class: 'shadow' }, [['path', { d: SHAPE }]])
    var glass = document.createElement('div')
    glass.className = 'glass'
    button.appendChild(glass)
    svg(button, { viewBox: '0 0 48 40', class: 'rim' }, [
      ['linearGradient', { id: 'ee-rim', x1: 0, y1: 0, x2: 0.4, y2: 1 }, [
        ['stop', { offset: 0, 'stop-color': '#18181b', 'stop-opacity': 0.1 }],
        ['stop', { offset: 1, 'stop-color': '#18181b', 'stop-opacity': 0.24 }],
      ]],
      ['path', { d: SHAPE }],
      ['circle', { cx: 14.5, cy: 17, r: 3.2 }],
      ['circle', { cx: 24, cy: 17, r: 3.2 }],
      ['circle', { cx: 33.5, cy: 17, r: 3.2 }],
    ])
  }

  function draw(look) {
    var accent = look.accentColor && HEX.test(look.accentColor) ? look.accentColor : '#2f5d50'
    var radius = Math.max(0, Math.min(32, Number(look.radius) || 16))
    var side = look.position === 'bottom-left' ? 'left' : 'right'
    style.textContent =
      ':host{all:initial}' +
      '.launcher{position:fixed;bottom:20px;' + side + ':20px;z-index:2147483646;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:' + accent + ';color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 20px rgba(0,0,0,.2)}' +
      '.launcher:focus-visible{outline:3px solid ' + accent + ';outline-offset:3px}' +
      '.launcher svg{width:26px;height:26px;fill:currentColor}' +
      '.panel{position:fixed;bottom:88px;' + side + ':20px;z-index:2147483647;box-sizing:border-box;width:380px;height:min(600px,calc(100vh - 110px));border-radius:' + radius + 'px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.25);background:#fff}' +
      '.panel[hidden]{display:none}' +
      '.panel iframe{border:0;width:100%;height:100%;display:block}' +
      // Over the chat page's header (public/chat-page.ts), left of its close button.
      '.grip{position:absolute;top:0;left:0;right:52px;height:52px;cursor:grab;touch-action:none}' +
      (movable ? GLASS_CSS : '') +
      '@media ' + FULL + '{.panel{left:0!important;right:0!important;top:0!important;bottom:0!important;width:100%!important;height:100%!important;border-radius:0;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}.grip{display:none}' + (menuOnPhones ? '.launcher{display:none}' : '') + '}'
    while (button.firstChild) button.removeChild(button.firstChild)
    if (movable) glassBubble()
    else svg(button, { viewBox: '0 0 24 24' }, [['path', { d: ICONS[look.launcherIcon] || ICONS.chat }]])
    button.setAttribute('aria-label', String(look.botName || 'Chat'))
  }

  // Dragging. A place is the distance to the nearest window edges ({ h: 'left'|'right', x, v: 'top'|'bottom', y }),
  // so it stays in its corner when the window changes size; null = the look's corner / next to the launcher.
  var KEY = 'ee-support:place'
  var SIZE = 48
  var GAP = 12
  var EDGE = 8
  var place = { launcher: null, panel: null }
  function clamp(n, max) {
    return Math.max(EDGE, Math.min(n, Math.max(EDGE, max - EDGE)))
  }
  function validPlace(p) {
    return p && (p.h === 'left' || p.h === 'right') && (p.v === 'top' || p.v === 'bottom') && isFinite(p.x) && isFinite(p.y) ? p : null
  }
  function toPlace(left, top, w, h) {
    var right = window.innerWidth - left - w
    var bottom = window.innerHeight - top - h
    return { h: left <= right ? 'left' : 'right', x: Math.min(left, right), v: top <= bottom ? 'top' : 'bottom', y: Math.min(top, bottom) }
  }
  function toPoint(p, w, h) {
    return {
      left: clamp(p.h === 'left' ? p.x : window.innerWidth - p.x - w, window.innerWidth - w),
      top: clamp(p.v === 'top' ? p.y : window.innerHeight - p.y - h, window.innerHeight - h),
    }
  }
  function put(node, left, top) {
    node.style.left = left + 'px'
    node.style.top = top + 'px'
    node.style.right = node.style.bottom = 'auto'
  }
  /** Above the launcher, else below it, else beside it: wherever the chat has room without covering it. */
  function besideLauncher(b) {
    var W = window.innerWidth
    var H = window.innerHeight
    var above = b.top - GAP - EDGE
    var below = H - b.top - SIZE - GAP - EDGE
    if (Math.max(above, below) >= 420) {
      var h = Math.min(600, Math.max(above, below))
      return { left: clamp(b.left + SIZE / 2 > W / 2 ? b.left + SIZE - 380 : b.left, W - 380), top: above >= below ? b.top - GAP - h : b.top + SIZE + GAP, width: 380, height: h }
    }
    var toLeft = b.left - GAP - EDGE
    var toRight = W - b.left - SIZE - GAP - EDGE
    var w = Math.min(380, Math.max(toLeft, toRight))
    var full = Math.min(600, H - 2 * EDGE)
    return { left: toLeft >= toRight ? b.left - GAP - w : b.left + SIZE + GAP, top: clamp(b.top + SIZE / 2 - full / 2, H - full), width: w, height: full }
  }
  function layout() {
    if (!movable) return
    if (place.launcher) {
      var b = toPoint(place.launcher, SIZE, SIZE)
      put(button, b.left, b.top)
      var p = besideLauncher(b)
      frameBox.style.width = p.width + 'px'
      frameBox.style.height = p.height + 'px'
      put(frameBox, p.left, p.top)
    }
    if (place.panel && !frameBox.hidden) {
      frameBox.style.width = frameBox.style.height = ''
      var at = toPoint(place.panel, frameBox.offsetWidth, frameBox.offsetHeight)
      put(frameBox, at.left, at.top)
    }
  }
  /** Drags `node` by `handle`; below 5px it stays a click. `moved` stores the new place. */
  function draggable(handle, node, moved) {
    var from = null
    var dragged = false
    // No text selection while dragging: the next drag would start on the selection and become the browser's own.
    handle.addEventListener('mousedown', function (ev) {
      ev.preventDefault()
    })
    handle.addEventListener('dragstart', function (ev) {
      ev.preventDefault()
    })
    handle.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return
      var r = node.getBoundingClientRect()
      from = { x: ev.clientX, y: ev.clientY, left: r.left, top: r.top, w: r.width, h: r.height }
      dragged = false
      handle.setPointerCapture(ev.pointerId)
    })
    handle.addEventListener('pointermove', function (ev) {
      if (!from) return
      var dx = ev.clientX - from.x
      var dy = ev.clientY - from.y
      if (!dragged && Math.abs(dx) + Math.abs(dy) < 5) return
      dragged = true
      node.classList.add('dragging')
      moved(toPlace(clamp(from.left + dx, window.innerWidth - from.w), clamp(from.top + dy, window.innerHeight - from.h), from.w, from.h))
      layout()
    })
    function end() {
      if (!from) return
      from = null
      node.classList.remove('dragging')
      if (!dragged) return
      try {
        localStorage.setItem(KEY, JSON.stringify(place))
      } catch (e) {
        console.error('support widget: the place is kept for this page view only', e)
      }
    }
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
    // The click that ends a drag is not a press of the launcher.
    handle.addEventListener('click', function (ev) {
      if (!dragged) return
      dragged = false
      ev.stopImmediatePropagation()
    })
  }
  if (movable) {
    try {
      var kept = JSON.parse(localStorage.getItem(KEY) || 'null')
      if (kept) place = { launcher: validPlace(kept.launcher), panel: validPlace(kept.panel) }
    } catch (e) {
      console.error('support widget: the remembered place could not be read', e)
    }
    // Moving the launcher takes the chat along; moving the chat leaves the launcher where it is.
    draggable(button, button, function (p) {
      place = { launcher: p, panel: null }
    })
    draggable(grip, frameBox, function (p) {
      place.panel = p
    })
    window.addEventListener('resize', layout)
  }

  function open() {
    if (!frame) {
      frame = document.createElement('iframe')
      var lang = document.documentElement.lang || navigator.language || ''
      frame.src = base + '/chat' + qs + '&lang=' + encodeURIComponent(lang)
      frame.title = button.getAttribute('aria-label') || 'Chat'
      frame.setAttribute('allow', 'clipboard-write')
      frameBox.insertBefore(frame, frameBox.firstChild)
    }
    frameBox.hidden = false
    layout()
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
      layout()
      window.addEventListener('ee-support:open', open)
      window.dispatchEvent(new CustomEvent('ee-support:available'))
    })
    .catch(function (err) {
      console.error(err)
    })
})()
