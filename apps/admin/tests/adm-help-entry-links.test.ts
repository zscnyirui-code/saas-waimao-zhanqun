// A7-01 / A7-03: a signed-in merchant on a desktop browser can get to the help center and to the self-check by following
// links. Before this, /help was only listed on the phone's "More" page and nothing at all linked to /help/diagnostics.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/session', () => ({
  requireSession: async () => ({ tenantId: 'a7630000-0000-4000-8000-000000000001', userId: 'a7630000-0000-4000-8000-000000000011' }),
}))
// The ticket titles are optional on /help and the stored overview is optional on /settings: no database is needed for the links.
vi.mock('@/server/db', () => ({ getDb: async () => Promise.reject(new Error('no database in this test')) }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (config: unknown) => config,
  getLocale: async () => ctx.locale,
  getTranslations: async () => (key: string) => key,
}))

import HelpCenterPage from '@/app/help/page'
import SettingsPage from '@/app/settings/page'
import { DESKTOP_NAV } from '@/components/nav'

async function pageLinks(page: () => Promise<ReactElement>): Promise<{ href: string; text: string }[]> {
  const shell = (await page()) as ReactElement<{ children: ReactNode }>
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale], timeZone: 'UTC' }, shell.props.children),
  )
  return [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gs)].map((m) => ({
    href: String(m[1]),
    text: String(m[2])
      .replace(/<[^>]+>/g, '')
      .trim(),
  }))
}

describe.each([
  ['en', /help/i, /check|diagnos/i],
  ['zh-CN', /帮助/, /诊断|自检|检查/],
] as const)('help entries (%s)', (locale, helpText, checkText) => {
  beforeEach(() => {
    ctx.locale = locale
    vi.stubEnv('DATABASE_URL', '')
  })

  it('the help center links to the self-check page', async () => {
    const link = (await pageLinks(HelpCenterPage)).find((l) => l.href === '/help/diagnostics')
    expect(link, 'no link to /help/diagnostics on /help').toBeDefined()
    expect(link?.text).toMatch(checkText)
  })

  it('the desktop navigation or the settings page links to the help center', async () => {
    const inNav = DESKTOP_NAV.flatMap((item) => [item.href, ...(item.children ?? []).map((child) => child.href)]).includes('/help')
    const link = (await pageLinks(SettingsPage)).find((l) => l.href === '/help')
    expect(inNav || link !== undefined, 'no link to /help in the desktop navigation or on /settings').toBe(true)
    if (link) expect(link.text).toMatch(helpText)
  })
})
