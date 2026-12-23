import { describe, expect, it } from 'vitest'
import { websiteOrigins } from './website-origins'

describe('websiteOrigins', () => {
  it('takes what a person types and adds the www twin of a plain domain', () => {
    for (const typed of ['example.com', ' https://example.com/shop?x=1 ', 'www.example.com', 'https://www.example.com/'])
      expect(websiteOrigins(typed)).toEqual(['https://example.com', 'https://www.example.com'])
  })
  it('keeps a subdomain, a port and a local address as they are', () => {
    expect(websiteOrigins('shop.example.com')).toEqual(['https://shop.example.com'])
    expect(websiteOrigins('http://localhost:5173')).toEqual(['http://localhost:5173'])
  })
  it('is null while it is no web address', () => {
    for (const typed of ['', '  ', 'example', 'mailto:a@b.de', 'ftp://example.com', 'a b.com']) expect(websiteOrigins(typed)).toBeNull()
  })
})
