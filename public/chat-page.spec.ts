import { describe, expect, it } from 'vitest'
import { DEFAULT_STYLE } from '../types'
import { instancesSite, site } from '../store-contract'
import { renderChatPage, scriptJson } from './chat-page'

const NONCE = 'bm9uY2Vub25jZW5vbmNlMTI='

describe('chat page', () => {
  it('site text can’t break out of the config script or the title', () => {
    const evil = '</script><script>alert(1)</script><!--'
    const html = renderChatPage({ site: { ...site('s'), style: { ...DEFAULT_STYLE, botName: evil, greeting: evil, suggestedQuestions: [evil] } }, parents: ['https://k.de'], locale: 'en', retentionMonths: 12, nonce: NONCE })
    expect(html).not.toContain('<script>alert(1)')
    expect(html.match(/<\/script>/g)).toHaveLength(2)
    expect(html).toContain('<title>&lt;/script&gt;')
    expect(scriptJson('<!-- ')).toBe('"\\u003c!--\\u2028"')
  })

  it('a style colour that is not #hex fails loud; German strings for de', () => {
    expect(() => renderChatPage({ site: { ...site('s'), style: { ...DEFAULT_STYLE, accentColor: 'red;}body{' } }, parents: ['https://k.de'], locale: 'en', retentionMonths: 12, nonce: NONCE })).toThrow(/#hex/)
    const html = renderChatPage({ site: site('s'), parents: ['https://k.de'], locale: 'de', retentionMonths: 6, nonce: NONCE })
    expect(html).toContain('<html lang="de">')
    expect(html).toContain('6 Monate')
    expect(html).toContain('prefers-color-scheme:dark')
  })

  it('names the parents it believes and whether the chat needs a pass (instances)', () => {
    const cfg = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="cfg">(.*?)<\/script>/)![1])
    expect(cfg(renderChatPage({ site: site('s'), parents: ['https://k.de'], locale: 'en', retentionMonths: 12, nonce: NONCE }))).toMatchObject({ instances: false, parents: ['https://k.de'] })
    const html = renderChatPage({ site: instancesSite('i'), parents: ['https://acme.eigenenterprise.app'], locale: 'en', retentionMonths: 12, nonce: NONCE })
    expect(cfg(html)).toMatchObject({ instances: true, parents: ['https://acme.eigenenterprise.app'] })
    // The pass comes by postMessage only: the page never reads it from its own URL.
    expect(html).not.toMatch(/location\.search|searchParams/)
    expect(html).toContain("d.type !== 'ee-support:visitor'")
  })

  it('inside an instance the chat is black and white like the app; a channel’s own accent still wins', () => {
    const page = (kind: 'website' | 'instances', accentColor: string | null) =>
      renderChatPage({ site: { ...site('s'), kind, style: { ...DEFAULT_STYLE, accentColor } }, parents: ['https://k.de'], locale: 'en', retentionMonths: 12, nonce: NONCE })
    expect(page('instances', null)).toContain(':root{--accent:#18181b}')
    expect(page('instances', '#abcdef')).not.toContain(':root{--accent:#18181b}')
    expect(page('instances', '#abcdef')).toContain('--accent:#abcdef;')
    expect(page('website', null)).not.toContain(':root{--accent:#18181b}')
    expect(page('website', null)).toContain('(prefers-color-scheme:dark){:root{--accent:#f4f4f5;--on-accent:#18181b}}')
    expect(page('website', '#1f43ff')).not.toContain('--on-accent:#18181b')
  })

  it('only the chat inside an instance has the app look: see-through, themed by the app, its own message line', () => {
    const page = (s: ReturnType<typeof site>) => renderChatPage({ site: s, parents: ['https://k.de'], locale: 'en', retentionMonths: 12, nonce: NONCE })
    const app = page(instancesSite('i'))
    expect(app).toContain('<body class="app">')
    expect(app).toContain('html,body{background:none}')
    expect(app).toContain('id="mark"')
    const web = page(site('s'))
    expect(web).toContain('<body>')
    expect(web).not.toContain('.app ')
    expect(web).not.toContain('id="mark"')
  })

  it('carries its words in both languages, so it can follow the page; the company’s own words stay as written', () => {
    const texts = (style: object) => {
      const html = renderChatPage({ site: { ...site('s'), style: { ...DEFAULT_STYLE, ...style } }, parents: ['https://k.de'], locale: 'de', retentionMonths: 12, nonce: NONCE })
      expect(html).toContain("d.type === 'ee-support:lang'")
      return JSON.parse(html.match(/<script type="application\/json" id="cfg">(.*?)<\/script>/)![1]).texts
    }
    const own = texts({})
    expect([own.de.greeting, own.en.greeting]).toEqual(['Hallo! Wie können wir helfen?', 'Hi! How can we help?'])
    const theirs = texts({ greeting: 'Moin!' })
    expect([theirs.de.greeting, theirs.en.greeting]).toEqual(['Moin!', 'Moin!'])
  })
})
