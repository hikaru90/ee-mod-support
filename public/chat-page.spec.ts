import { describe, expect, it } from 'vitest'
import { DEFAULT_STYLE } from '../types'
import { site } from '../store-contract'
import { renderChatPage, scriptJson } from './chat-page'

const NONCE = 'bm9uY2Vub25jZW5vbmNlMTI='

describe('chat page', () => {
  it('site text can’t break out of the config script or the title', () => {
    const evil = '</script><script>alert(1)</script><!--'
    const html = renderChatPage({ site: { ...site('s'), style: { ...DEFAULT_STYLE, botName: evil, greeting: evil, suggestedQuestions: [evil] } }, locale: 'en', retentionMonths: 12, nonce: NONCE })
    expect(html).not.toContain('<script>alert(1)')
    expect(html.match(/<\/script>/g)).toHaveLength(2)
    expect(html).toContain('<title>&lt;/script&gt;')
    expect(scriptJson('<!-- ')).toBe('"\\u003c!--\\u2028"')
  })

  it('a style colour that is not #hex fails loud; German strings for de', () => {
    expect(() => renderChatPage({ site: { ...site('s'), style: { ...DEFAULT_STYLE, accentColor: 'red;}body{' } }, locale: 'en', retentionMonths: 12, nonce: NONCE })).toThrow(/#hex/)
    const html = renderChatPage({ site: site('s'), locale: 'de', retentionMonths: 6, nonce: NONCE })
    expect(html).toContain('<html lang="de">')
    expect(html).toContain('6 Monate')
    expect(html).toContain('prefers-color-scheme:dark')
  })
})
