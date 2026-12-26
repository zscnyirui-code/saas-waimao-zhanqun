// @vitest-environment happy-dom
// ADM-LOGIN-SIGNUP-HANDOFF · regression tests for /login:
// 1. Renders zero Chinese CJK characters in English UI ("Don't have a workspace yet?" / "Sign up free and launch now →")
//    while preserving Chinese copy in zh-CN UI;
// 2. Forwards safe whitelisted signup handoff params (referral, ref, invite, industry, plan, locale, utm_source, utm_medium, utm_campaign)
//    on the /signup link while stripping PII (email, company), XSS payloads, and raw 36-char UUIDs;
// 3. Disables fake client-only SMS OTP (smsChannelMode="b008-disabled") when APP_PROFILE=production or staging without SMS_PROVIDER_MODE.

import { MESSAGES } from '@platform/i18n'
import { NextRequest } from 'next/server'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  currentSession: vi.fn(),
  activeLocale: 'en' as 'en' | 'zh-CN',
}))

vi.mock('@/server/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/auth')>()
  return { ...actual, isLoginAvailable: () => true }
})
vi.mock('@/app/login/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/login/actions')>()
  const codeStep = { step: 'code', email: 'new@merchant.test' }
  return { ...actual, requestCode: async () => codeStep, verifyCode: async () => ({ ...codeStep, error: 'noAccount' }) }
})
vi.mock('@/server/session', () => ({ currentSession: mocks.currentSession, requireSession: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) =>
    createTranslator({ locale: mocks.activeLocale, messages: MESSAGES[mocks.activeLocale], namespace }),
}))
vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('div', { 'data-testid': 'language-switcher' }, 'EN'),
}))
vi.mock('@/app/login/passkey-sign-in', () => ({
  PasskeySignIn: () => h('div', { 'data-testid': 'passkey-sign-in' }),
}))

import LoginPage from '@/app/login/page'
import { proxy } from '../src/proxy'

const ORIGIN = 'https://admin.example.test'
const CJK_RE = /[\u4e00-\u9fff]/

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', 'local')
  mocks.activeLocale = 'en'
  mocks.currentSession.mockReset().mockResolvedValue(null)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function mountWithIntl(locale: 'en' | 'zh-CN', node: ReactNode) {
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
  })
}

describe('ADM-LOGIN-SIGNUP-HANDOFF · /login English zero-CJK, signup handoff forwarding, and production SMS mode', () => {
  it('1. renders zero Chinese CJK in English UI and forwards safe whitelisted signup handoff params on /signup link', async () => {
    mocks.activeLocale = 'en'

    const loginTree = await LoginPage({
      searchParams: Promise.resolve({
        referral: '9F3AC21B',
        ref: 'spring_partner',
        invite: 'INV-2026-ACME',
        industry: 'appliances',
        plan: 'growth',
        locale: 'en',
        utm_source: 'www_join',
        utm_medium: 'cta',
        utm_campaign: 'q4_launch',
        utm_content: 'hero',
        utm_term: 'trade_site',
        billing: 'annual',
        email: 'private@leak.test',
        company: 'Secret Co',
      }),
    })
    await mountWithIntl('en', loginTree)

    expect(host.textContent ?? '').not.toMatch(CJK_RE)
    expect(host.textContent ?? '').toContain("Don't have a workspace yet?")
    expect(host.textContent ?? '').toContain('Sign up free and launch now →')

    const signupLink = host.querySelector<HTMLAnchorElement>('a[href^="/signup"]')
    expect(signupLink).not.toBeNull()
    expect(signupLink?.className).toContain('min-h-11')
    const hrefUrl = new URL(signupLink?.getAttribute('href') ?? '', ORIGIN)
    expect(hrefUrl.pathname).toBe('/signup')
    expect(hrefUrl.searchParams.get('referral')).toBe('9F3AC21B')
    expect(hrefUrl.searchParams.get('ref')).toBe('spring_partner')
    expect(hrefUrl.searchParams.get('invite')).toBe('INV-2026-ACME')
    expect(hrefUrl.searchParams.get('industry')).toBe('appliances')
    expect(hrefUrl.searchParams.get('plan')).toBe('growth')
    expect(hrefUrl.searchParams.get('locale')).toBe('en')
    expect(hrefUrl.searchParams.get('utm_source')).toBe('www_join')
    expect(hrefUrl.searchParams.get('utm_medium')).toBe('cta')
    expect(hrefUrl.searchParams.get('utm_campaign')).toBe('q4_launch')
    expect(hrefUrl.searchParams.get('utm_content')).toBe('hero')
    expect(hrefUrl.searchParams.get('utm_term')).toBe('trade_site')
    expect(hrefUrl.searchParams.get('billing')).toBe('annual')
    expect(hrefUrl.searchParams.has('email')).toBe(false)
    expect(hrefUrl.searchParams.has('company')).toBe(false)
  })

  it('2. strips raw 36-char UUIDs and XSS characters from /signup query forwarding and preserves plain /signup when empty', async () => {
    mocks.activeLocale = 'zh-CN'

    const dirtyTree = await LoginPage({
      searchParams: Promise.resolve({
        referral: '11111111-2222-4333-8444-555555555555',
        utm_source: '<script>alert(1)</script>',
      }),
    })
    await mountWithIntl('zh-CN', dirtyTree)

    expect(host.textContent ?? '').toContain('还没有企业工作台？')
    expect(host.textContent ?? '').toContain('免费注册并立即开通 →')
    const signupLink = host.querySelector<HTMLAnchorElement>('a[href^="/signup"]')
    expect(signupLink?.getAttribute('href')).toBe('/signup')
  })

  it.each([
    ['production', ''],
    ['staging', ''],
    ['production', 'typo'],
  ])('3. shows the SMS-unavailable card when APP_PROFILE=%s and SMS_PROVIDER_MODE="%s"', async (profile, smsMode) => {
    mocks.activeLocale = 'en'
    vi.stubEnv('APP_PROFILE', profile)
    vi.stubEnv('SMS_PROVIDER_MODE', smsMode)

    const tree = await LoginPage({ searchParams: Promise.resolve({}) })
    await mountWithIntl('en', tree)

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-sms-action="open-sms"]')?.click()
    })

    expect(host.querySelector('[data-sms-b008-degraded="true"]')).not.toBeNull()
    expect(host.querySelector('input[name="phone"]')).toBeNull()
    expect(host.querySelector('input[name="smsCode"]')).toBeNull()
  })

  it('5. keeps the handoff params on the sign-up link shown when the email has no workspace', async () => {
    const tree = await LoginPage({ searchParams: Promise.resolve({ invite: 'INV-2026-ACME' }) })
    await mountWithIntl('en', tree)
    const submit = async (field: string, value: string) => {
      const input = host.querySelector<HTMLInputElement>(`input[name="${field}"]`)
      if (input) input.value = value
      await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click())
    }
    await submit('email', 'new@merchant.test')
    await submit('code', '123456')

    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[href^="/signup"]')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/signup?invite=INV-2026-ACME', '/signup?invite=INV-2026-ACME'])
  })

  it('4. keeps the interactive SMS fallback in the local profile', async () => {
    vi.stubEnv('SMS_PROVIDER_MODE', '')

    const tree = await LoginPage({ searchParams: Promise.resolve({}) })
    await mountWithIntl('en', tree)
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-sms-action="open-sms"]')?.click()
    })

    expect(host.querySelector('[data-sms-b008-degraded="true"]')).toBeNull()
    expect(host.querySelector('input[name="phone"]')).not.toBeNull()
  })
})

describe('ADM-LOGIN-SIGNUP-HANDOFF · /login?locale= from the website', () => {
  const visit = (path: string, init?: { method?: string; cookie?: string }) =>
    proxy(new NextRequest(`${ORIGIN}${path}`, { method: init?.method ?? 'GET', headers: init?.cookie ? { cookie: init.cookie } : {} }))

  it.each([
    ['en', 'locale=zh-CN'],
    ['zh-CN', 'locale=en'],
  ])('switches to %s, keeps the other parameters and leaves the language out of the address', async (locale, cookie) => {
    const res = await visit(`/login?locale=${locale}&invite=INV-2026-ACME&next=%2Fsite`, { cookie })

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe(`${ORIGIN}/login?invite=INV-2026-ACME&next=%2Fsite`)
    expect(res.headers.get('set-cookie')).toContain(`locale=${locale};`)
  })

  it('ignores an unknown language, and does not undo the language switcher, which posts to the same address', async () => {
    for (const res of [await visit('/login?locale=fr'), await visit('/login?locale=en', { method: 'POST' })]) {
      expect(res.headers.get('location')).toBeNull()
      expect(res.headers.get('set-cookie')).toBeNull()
    }
  })
})
