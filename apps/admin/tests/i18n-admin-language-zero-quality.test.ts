// J2-03: exercise the public negotiator and the merchant admin's actual request-config callback.
import { MESSAGES, negotiateAdminLocale } from '@platform/i18n'
import { describe, expect, it, vi } from 'vitest'
import getAdminRequestConfig from '../src/i18n/request.ts'

vi.mock('next/headers', () => ({
  cookies: async () => new Map(),
  headers: async () => new Headers({ 'accept-language': 'en-US; q=0, zh-CN;q=0.8' }),
}))
vi.mock('next-intl/server', () => ({ getRequestConfig: (callback: unknown) => callback }))

describe('Accept-Language: zero quality is not a browser preference', () => {
  it.each([
    ['en-US; q=0, zh-CN;q=0.8', 'zh-CN'],
    ['zh-CN \t;\tQ=0.000, en;q=0.4', 'en'],
    ['en-US;q=0, zh-CN;q=0.8', 'zh-CN'],
    ['en-US;q=0.1, zh-CN;q=0', 'en'],
  ])('uses the available positive-weight alternative for %s', (header, expected) => {
    expect(negotiateAdminLocale(null, header)).toBe(expected)
  })

  it.each(['en;q=0, *;q=0.5', 'fr, en;q=0'])('keeps the normal zh-CN fallback rather than selecting rejected English for %s', (header) => {
    expect(negotiateAdminLocale(undefined, header)).toBe('zh-CN')
  })

  it('preserves an explicitly chosen supported language even if that browser assigns it zero weight', () => {
    expect(negotiateAdminLocale('en', 'en;q=0, zh-CN;q=1')).toBe('en')
  })

  it('keeps the existing default when the header is absent', () => {
    expect(negotiateAdminLocale(null, null)).toBe('zh-CN')
  })

  it('serves the accepted language and its real messages through the admin request config', async () => {
    const config = await getAdminRequestConfig({ requestLocale: Promise.resolve(undefined) })
    expect(config.locale).toBe('zh-CN')
    expect(config.messages).toEqual(MESSAGES['zh-CN'])
  })
})
