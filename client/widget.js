/*!
 * eigenEnterprise Support widget loader (plan/phase-support.md §3.1). One line on any website:
 *   <script src="https://<instance>/pub/support/static/widget.js" data-site="site_…" async></script>
 * An eigenEnterprise instance gives the pass Cloud signed for it and the signed-in person instead, and
 * no site (the pass goes to the support instance's one customers channel, plan/phase-support-channels.md §3):
 *   … data-pass="<pass>" data-name="<name>" data-email="<email>" …
 * In an instance (data-pass) the launcher becomes the chat: it slides sideways into the message line, then
 * rises to the conversation, and folds back the same way. Launcher and open chat (by its header) can be
 * dragged anywhere; the place is remembered per browser. With data-launcher="menu" the page has its own entry for phones (below 768px):
 * no launcher is drawn there and the chat fills the screen. The page and the widget talk by window events:
 *   ee-support:available  widget → page: the chat can be opened now (never sent when the look was refused)
 *   ee-support:open       page → widget: open the chat
 * Draws a launcher in a shadow root (the page's CSS can't reach it) and opens the chat in an iframe
 * served by the instance (the page's JS can't read it). The pass rides in the frame's and the look's
 * URL (the server checks it to know who may frame the chat; it is a signed statement, not a secret);
 * the chat itself takes the pass, name and email only by postMessage, only to the instance's origin.
 * The chat speaks the language of the page's <html lang>, and follows it when it changes.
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
    help: 'M12 3a9 9 0 100 18 9 9 0 000-18zm0 13.5a1.1 1.1 0 110 2.2 1.1 1.1 0 010-2.2zM12 6.5a3.2 3.2 0 00-3.2 3.2h2a1.2 1.2 0 112.4 0c0 1.2-2.2 1.3-2.2 3.6h2c0-1.6 2.2-1.9 2.2-3.6A3.2 3.2 0 0012 6.5z',
    sparkle: 'M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z',
  }
  var HEX = /^#[0-9a-fA-F]{3,8}$/
  /** Where the chat fills the screen: small phones; with the page's own entry, everywhere its menu is a drawer and
   *  on every touch screen (a phone on its side, a tablet), where the bubble would lie on the page's send button. */
  var FULL = menuOnPhones ? '(max-width:767.98px),(pointer:coarse)' : '(max-width:480px)'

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
  root.appendChild(style)
  root.appendChild(frameBox)
  root.appendChild(button)

  // The chat launcher is a small speech bubble of white glass, no disc and no brand colour (owner
  // 2026-12-23 in instances, 2026-12-25 on websites too): a soft shadow, the glass (blurs the page behind it), then its hairline border and three dots.
  var SHAPE = 'M24 .25H12C4 .25 .25 4 .25 11V15C.25 22 4 25.75 12 25.75H24.5L28 29.2Q29.2 30.2 29.2 28.8V25.1C33.6 23.9 35.75 20.5 35.75 15V11C35.75 4 32 .25 24 .25Z'
  function glassCss(side) {
    return '.launcher{bottom:14px;' + side + ':14px;width:49px;height:49px;border-radius:17px;background:none;box-shadow:none}' +
    '.launcher:focus-visible{outline-color:#71717a;outline-offset:0}' +
    '.launcher svg,.glass{position:absolute;left:2px;top:6px;width:45px;height:37.5px;overflow:visible}' +
    '.launcher .shadow{top:8px;fill:#000;opacity:.18;filter:blur(4px)}' +
    // The clip path is in the shape's own 36×30 px; the scale brings it to the drawn size.
    '.glass{width:36px;height:30px;transform:scale(1.25);transform-origin:0 0;clip-path:path("' + SHAPE + '");background:linear-gradient(160deg,rgba(255,255,255,.92),rgba(255,255,255,.7));-webkit-backdrop-filter:blur(7px) saturate(1.5);backdrop-filter:blur(7px) saturate(1.5);transition:background-color .15s}' +
    '.launcher:hover .glass{background-color:rgba(255,255,255,.6)}' +
    '.launcher .rim{fill:none;stroke:#000;stroke-opacity:.1;stroke-width:.5}' +
    '.launcher .rim circle{fill:#000;fill-opacity:.2;stroke:none}'
  }
  function inAppCss() {
    return '.launcher{touch-action:none}.launcher.gone{visibility:hidden}' +
    '.panel{border-radius:20px;overflow:hidden;background:rgba(242,242,242,.97);-webkit-backdrop-filter:blur(24px) saturate(1.5);backdrop-filter:blur(24px) saturate(1.5);box-shadow:0 0 0 .5px rgba(0,0,0,.1),0 2px 6px rgba(0,0,0,.05),0 16px 48px rgba(0,0,0,.16)}' +
    '.panel.dark{background:rgba(29,40,51,.97);box-shadow:0 0 0 .5px rgba(255,255,255,.14),0 16px 48px rgba(0,0,0,.4)}' +
    // The chat keeps its final size, pinned to the corner the panel grows from: growing only uncovers it.
    '.panel iframe{position:absolute;opacity:0;transition:opacity .18s}' +
    '.panel.ready iframe{opacity:1}' +
    '.x{position:absolute;top:8px;right:8px;width:32px;height:32px;padding:0;border:0;border-radius:11px;background:none;color:#5c5c5c;cursor:pointer}' +
    '.x:hover{background:rgba(0,0,0,.05);color:#1d1d1f}' +
    '.x:focus-visible{outline:2px solid #71717a}' +
    '.x svg{position:absolute;left:8px;top:8px;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round}' +
    '.dark .x{color:#a5abb4}.dark .x:hover{background:rgba(255,255,255,.08);color:#e1e5ea}' +
    // Until the chat has loaded: the launcher's three dots, breathing.
    '.wait{position:absolute;left:50%;top:50%;margin:-3px 0 0 -15px;display:flex;gap:6px;opacity:0;animation:ee-in .2s .5s forwards}' +
    '.ready .wait{display:none}' +
    '.wait i{width:6px;height:6px;border-radius:50%;background:#8a8a8f;animation:ee-dot 1.2s infinite}.wait i+i{animation-delay:.15s}.wait i+i+i{animation-delay:.3s}' +
    '@keyframes ee-in{to{opacity:1}}@keyframes ee-dot{0%,60%,100%{opacity:.25}30%{opacity:.8}}' +
    '.dragging,.dragging .grip{cursor:grabbing}'
  }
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
    svg(button, { viewBox: '0 0 36 30', class: 'shadow' }, [['path', { d: SHAPE }]])
    var glass = document.createElement('div')
    glass.className = 'glass'
    button.appendChild(glass)
    svg(button, { viewBox: '0 0 36 30', class: 'rim' }, [
      ['path', { d: SHAPE }],
      ['circle', { cx: 11, cy: 13, r: 2.2 }],
      ['circle', { cx: 18, cy: 13, r: 2.2 }],
      ['circle', { cx: 25, cy: 13, r: 2.2 }],
    ])
  }

  var side = 'right'
  function draw(look) {
    var glass = movable || look.launcherIcon === 'chat'
    var accent = look.accentColor && HEX.test(look.accentColor) ? look.accentColor : '#18181b'
    var radius = Math.max(0, Math.min(32, Number(look.radius) || 16))
    side = look.position === 'bottom-left' ? 'left' : 'right'
    style.textContent =
      ':host{all:initial}' +
      '.launcher{position:fixed;bottom:20px;' + side + ':20px;z-index:2147483646;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:' + accent + ';color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 20px rgba(0,0,0,.2)}' +
      '.launcher:focus-visible{outline:3px solid ' + accent + ';outline-offset:3px}' +
      '.launcher svg{width:26px;height:26px;fill:currentColor}' +
      '.panel{position:fixed;bottom:88px;' + side + ':20px;z-index:2147483647;box-sizing:border-box;width:380px;height:min(600px,calc(100vh - 110px));border-radius:' + radius + 'px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.25);background:#fff}' +
      '.panel[hidden]{display:none}' +
      '.panel iframe{border:0;width:100%;height:100%;display:block}' +
      // Over the chat page's header (public/chat-page.ts), left of its close button.
      '.grip{position:absolute;top:0;left:0;right:52px;height:48px;cursor:grab;touch-action:none}' +
      (glass ? glassCss(side) : '') +
      (movable ? inAppCss() : glass ? '.panel{bottom:76px;' + side + ':16px}' : '') +
      '@media ' + FULL + '{.panel{left:0!important;right:0!important;top:0!important;bottom:0!important;width:100%!important;height:100%!important;border-radius:0;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}.grip{display:none}' + (movable ? '.panel iframe{inset:0!important;width:100%!important;height:100%!important;padding:inherit;box-sizing:border-box}.x{top:calc(env(safe-area-inset-top) + 8px)}' : '') + (menuOnPhones ? '.launcher{display:none}' : '') + '}'
    while (button.firstChild) button.removeChild(button.firstChild)
    if (glass) glassBubble()
    else svg(button, { viewBox: '0 0 24 24' }, [['path', { d: ICONS[look.launcherIcon] }]])
    button.setAttribute('aria-label', String(look.botName || 'Chat'))
  }

  function loadChat() {
    if (frame) return
    frame = document.createElement('iframe')
    frame.src = base + '/chat' + qs + '&lang=' + encodeURIComponent(pageLang())
    frame.title = button.getAttribute('aria-label') || 'Chat'
    frame.setAttribute('allow', 'clipboard-write')
    frameBox.insertBefore(frame, frameBox.firstChild)
  }
  /** The chat speaks the page's language: its <html lang>, now (a website may switch without a reload). */
  function pageLang() {
    return document.documentElement.lang || navigator.language || ''
  }
  new MutationObserver(function () {
    if (frame) frame.contentWindow.postMessage({ type: 'ee-support:lang', lang: pageLang() }, instance)
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  var chat = movable ? inApp() : onWebsite()

  /** A website: the launcher stays in its corner and shows or hides the chat above it. */
  function onWebsite() {
    function open() {
      loadChat()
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
    return { open: open, close: close, layout: function () {}, ready: function () {} }
  }

  /** An eigenEnterprise instance: the launcher itself turns into the chat, and both can be dragged. */
  function inApp() {
    var KEY = 'ee-support:place'
    var SIZE = 49 // the launcher's box; its shape sits 2px inside
    var EDGE = 8
    var BAR = 66 // the message line's height (public/chat-page.ts, .app #composer)
    var full = window.matchMedia(FULL)
    var still = window.matchMedia('(prefers-reduced-motion: reduce)')
    var isOpen = false
    var grow = { h: 'left', v: 'up' }
    // The launcher's place: its distance to the nearest window edges, so it stays in its corner when the
    // window changes size; null = the look's corner.
    var place = null
    var running = []

    var x = document.createElement('button')
    x.type = 'button'
    x.className = 'x'
    x.setAttribute('aria-label', /^de/i.test(pageLang()) ? 'Chat schließen' : 'Close the chat')
    svg(x, { viewBox: '0 0 16 16' }, [['path', { d: 'M3.5 3.5l9 9M12.5 3.5l-9 9' }]])
    var wait = document.createElement('div')
    wait.className = 'wait'
    for (var i = 0; i < 3; i++) wait.appendChild(document.createElement('i'))
    frameBox.setAttribute('role', 'dialog')
    frameBox.appendChild(wait)
    frameBox.appendChild(grip)
    frameBox.appendChild(x)

    function clamp(n, max) {
      return Math.max(EDGE, Math.min(n, Math.max(EDGE, max - EDGE)))
    }
    function spot() {
      var W = window.innerWidth
      var H = window.innerHeight
      if (!place) return { left: side === 'left' ? 14 : W - 14 - SIZE, top: H - 14 - SIZE }
      return {
        left: clamp(place.h === 'left' ? place.x : W - place.x - SIZE, W - SIZE),
        top: clamp(place.v === 'top' ? place.y : H - place.y - SIZE, H - SIZE),
      }
    }
    function setPlace(left, top) {
      var right = window.innerWidth - left - SIZE
      var bottom = window.innerHeight - top - SIZE
      place = { h: left <= right ? 'left' : 'right', x: Math.min(left, right), v: top <= bottom ? 'top' : 'bottom', y: Math.min(top, bottom) }
    }
    /** The open chat: from the launcher's outer corner towards the middle of the window. */
    function openRect() {
      var b = spot()
      var W = window.innerWidth
      var H = window.innerHeight
      grow = { h: b.left + SIZE / 2 > W / 2 ? 'left' : 'right', v: b.top + SIZE / 2 > H / 2 ? 'up' : 'down' }
      var room = grow.v === 'up' ? b.top + SIZE - 2 - EDGE : H - b.top - 2 - EDGE
      var w = Math.min(380, W - 2 * EDGE)
      var h = Math.min(540, H - 2 * EDGE, Math.max(room, 440))
      return {
        left: clamp(grow.h === 'left' ? b.left + SIZE - 2 - w : b.left + 2, W - w),
        top: clamp(grow.v === 'up' ? b.top + SIZE - 2 - h : b.top + 2, H - h),
        w: w,
        h: h,
      }
    }
    function put(rect) {
      var atRight = grow.h === 'left'
      var atBottom = grow.v === 'up'
      var st = frameBox.style
      st.left = atRight ? 'auto' : rect.left + 'px'
      st.right = atRight ? window.innerWidth - rect.left - rect.w + 'px' : 'auto'
      st.top = atBottom ? 'auto' : rect.top + 'px'
      st.bottom = atBottom ? window.innerHeight - rect.top - rect.h + 'px' : 'auto'
      st.width = rect.w + 'px'
      st.height = rect.h + 'px'
      if (!frame) return
      frame.style.left = atRight ? 'auto' : '0'
      frame.style.right = atRight ? '0' : 'auto'
      frame.style.top = atBottom ? 'auto' : '0'
      frame.style.bottom = atBottom ? '0' : 'auto'
      frame.style.width = rect.w + 'px'
      frame.style.height = rect.h + 'px'
    }
    function layout() {
      var b = spot()
      button.style.left = b.left + 'px'
      button.style.top = b.top + 'px'
      button.style.right = button.style.bottom = 'auto'
      if (isOpen) put(openRect())
    }

    /** Plays the change; `done` runs only if nothing newer started meanwhile. */
    function play(list, done) {
      running.forEach(function (a) {
        a.cancel()
      })
      var mine = (running = list.map(function (a) {
        return a[0].animate(a[1], Object.assign({ fill: 'both' }, a[2]))
      }))
      Promise.all(
        mine.map(function (a) {
          return a.finished
        }),
      ).then(
        function () {
          mine.forEach(function (a) {
            a.cancel()
          })
          running = []
          done()
        },
        function () {}, // cancelled: a newer change took over
      )
    }
    function animate(opening, done) {
      var now = getComputedStyle(frameBox)
      if (still.matches || full.matches) {
        var away = still.matches ? { opacity: 0 } : { transform: 'translateY(100%)' }
        var here = still.matches ? { opacity: 1 } : { transform: 'none' }
        return play([[frameBox, opening ? [away, here] : [here, away], { duration: still.matches ? 120 : opening ? 340 : 240, easing: opening ? 'cubic-bezier(.2,.9,.25,1)' : 'cubic-bezier(.5,0,.8,.4)' }]], done)
      }
      var fresh = !running.length
      var w = parseFloat(frameBox.style.width)
      var h = parseFloat(frameBox.style.height)
      var dark = frameBox.classList.contains('dark')
      var white = 'rgba(255,255,255,.92)'
      var ground = dark ? 'rgba(29,40,51,.97)' : 'rgba(242,242,242,.97)'
      var from = { w: fresh ? (opening ? 45 : w) : parseFloat(now.width), h: fresh ? (opening ? 41 : h) : parseFloat(now.height) }
      if (opening) {
        // Sideways into the message line, then up to the conversation.
        play(
          [
            [frameBox, [{ width: from.w + 'px' }, { width: w + 'px' }], { duration: 280, easing: 'cubic-bezier(.3,.6,.1,1)' }],
            [
              frameBox,
              [
                { height: from.h + 'px', borderRadius: '17px', easing: 'cubic-bezier(.3,.6,.1,1)' },
                { height: Math.max(from.h, BAR) + 'px', borderRadius: '33px', offset: 0.36, easing: 'cubic-bezier(.25,.9,.25,1)' },
                { height: h + 'px', borderRadius: '20px' },
              ],
              { duration: 680 },
            ],
            [frameBox, [{ backgroundColor: white }, { backgroundColor: ground }], { duration: 200 }],
            [frame, [{ opacity: 0 }, { opacity: frameBox.classList.contains('ready') ? 1 : 0 }], { duration: 160, delay: 80 }],
            [button, [{ opacity: 1 }, { opacity: 0 }], { duration: 100 }],
            [x, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay: 380 }],
          ],
          done,
        )
      } else {
        // The way back: down to the message line, then sideways into the launcher.
        play(
          [
            [frameBox, [{ width: from.w + 'px' }, { width: '45px' }], { duration: 220, delay: 210, easing: 'cubic-bezier(.4,0,.2,1)' }],
            [
              frameBox,
              [
                { height: from.h + 'px', borderRadius: '20px', easing: 'cubic-bezier(.4,0,.2,1)' },
                { height: Math.min(from.h, BAR) + 'px', borderRadius: '33px', offset: 0.55, easing: 'cubic-bezier(.4,0,.2,1)' },
                { height: '41px', borderRadius: '17px' },
              ],
              { duration: 430 },
            ],
            [frameBox, [{ backgroundColor: ground }, { backgroundColor: white }], { duration: 160, delay: 270 }],
            [frame, [{ opacity: frameBox.classList.contains('ready') ? 1 : 0 }, { opacity: 0 }], { duration: 120, delay: 240 }],
            [button, [{ opacity: 0 }, { opacity: 1 }], { duration: 90, delay: 340 }],
            [x, [{ opacity: 1 }, { opacity: 0 }], { duration: 80 }],
          ],
          done,
        )
      }
    }
    function tell(message) {
      if (frame && frameBox.classList.contains('ready')) frame.contentWindow.postMessage(message, instance)
    }
    function theme() {
      return document.documentElement.classList.contains('dark') ? 'dark' : 'light' // the app's theme class
    }
    function follow() {
      frameBox.classList.toggle('dark', theme() === 'dark')
      // Equal schemes on both sides keep the frame see-through (the panel is the ground).
      if (frame) frame.style.colorScheme = theme()
      tell({ type: 'ee-support:theme', theme: theme() })
    }
    function shown() {
      button.classList.add('gone')
      if (!isOpen || !frame) return
      frame.focus()
      // On a touch screen the keyboard would cover the chat nobody has read yet.
      tell({ type: 'ee-support:shown', focus: window.matchMedia('(pointer: fine)').matches })
    }
    function open() {
      if (isOpen) return
      isOpen = true
      loadChat()
      follow()
      frameBox.hidden = false
      button.classList.remove('gone')
      button.setAttribute('aria-expanded', 'true')
      frameBox.setAttribute('aria-label', frame.title)
      layout()
      tell({ type: 'ee-support:opening' })
      animate(true, shown)
    }
    /** `byKey`: the focus goes back to the launcher (with its ring); a mouse needs neither. */
    function close(byKey) {
      if (!isOpen) return
      isOpen = false
      button.classList.remove('gone')
      button.setAttribute('aria-expanded', 'false')
      animate(false, function () {
        frameBox.hidden = true
        if (byKey) button.focus({ preventScroll: true })
      })
    }

    /** Drags `node` by `handle`; below 5px it stays a click. */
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
        if (ev.button !== 0 || running.length) return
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
        moved({ left: clamp(from.left + dx, window.innerWidth - from.w), top: clamp(from.top + dy, window.innerHeight - from.h), w: from.w, h: from.h })
      })
      function end() {
        if (!from) return
        from = null
        node.classList.remove('dragging')
        if (!dragged) return
        layout()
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
    try {
      var kept = JSON.parse(localStorage.getItem(KEY) || 'null')
      if (kept && (kept.h === 'left' || kept.h === 'right') && (kept.v === 'top' || kept.v === 'bottom') && isFinite(kept.x) && isFinite(kept.y)) place = kept
    } catch (e) {
      console.error('support widget: the remembered place could not be read', e)
    }
    draggable(button, button, function (r) {
      setPlace(r.left, r.top)
      layout()
    })
    // The open chat takes its launcher along, in the corner nearest to the window's: there it folds back,
    // and from there it opens in the same place again.
    draggable(grip, frameBox, function (r) {
      put(r)
      setPlace(
        r.left + r.w / 2 > window.innerWidth / 2 ? r.left + r.w + 2 - SIZE : r.left - 2,
        r.top + r.h / 2 > window.innerHeight / 2 ? r.top + r.h + 2 - SIZE : r.top - 2,
      )
    })
    button.addEventListener('click', open)
    x.addEventListener('click', function (ev) {
      close(ev.detail === 0)
    })
    // Pointing at the launcher already loads the chat, so it is there when the panel opens.
    ;['pointerenter', 'pointerdown', 'focus'].forEach(function (type) {
      button.addEventListener(type, loadChat)
    })
    window.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && isOpen && root.activeElement) close(true)
    })
    window.addEventListener('resize', layout)
    new MutationObserver(follow).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return {
      open: open,
      close: close,
      layout: layout,
      ready: function () {
        frameBox.classList.add('ready')
        follow()
        if (isOpen) tell({ type: 'ee-support:opening' })
        if (isOpen && !running.length) shown()
      },
    }
  }

  // Only the chat frame, on the instance's origin, is answered; the pass and the person go only there.
  window.addEventListener('message', function (ev) {
    if (!frame || ev.source !== frame.contentWindow || ev.origin !== instance) return
    var d = ev.data
    if (!d || typeof d.type !== 'string') return
    if (d.type === 'ee-support:ready') {
      frame.contentWindow.postMessage({ type: 'ee-support:visitor', pass: pass, name: name, email: email }, instance)
      frame.contentWindow.postMessage({ type: 'ee-support:lang', lang: pageLang() }, instance)
      chat.ready()
    } else if (d.type === 'ee-support:close') chat.close(true)
  })

  fetch(base + '/api/look' + qs, { credentials: 'omit' })
    .then(function (res) {
      if (!res.ok) throw new Error('support widget: ' + (site ? 'site ' + site : 'the customers channel') + ' answered ' + res.status + ' (is this page’s origin in the site’s allowed origins, or is the pass missing or expired?)')
      return res.json()
    })
    .then(function (look) {
      draw(look)
      ;(document.body || document.documentElement).appendChild(host)
      chat.layout()
      window.addEventListener('ee-support:open', chat.open)
      window.dispatchEvent(new CustomEvent('ee-support:available'))
    })
    .catch(function (err) {
      console.error(err)
    })
})()
