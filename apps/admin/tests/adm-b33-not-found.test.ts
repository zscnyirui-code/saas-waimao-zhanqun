// Batch 33: a page that is not there keeps the menu and offers a way home.
import { createElement as h, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const now = vi.hoisted(() => ({ session: null as unknown, locale: 'en' }))
vi.mock('@/server/session', () => ({ currentSession: async () => now.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => now.locale }))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children, title }: { children: ReactNode; title: string }) => h('div', { 'data-shell': title }, children),
}))

const render = async () => renderToStaticMarkup(await (await import('@/app/not-found')).default())

describe('a missing page', () => {
  it('links home inside the menu shell, in the screen language', async () => {
    now.session = { tenantId: 't', userId: 'u' }
    for (const [locale, title, home] of [
      ['en', 'Page not found', 'Back to Home'],
      ['zh-CN', '找不到这个页面', '回到首页'],
    ] as const) {
      now.locale = locale
      const html = await render()
      expect(html).toContain(`data-shell="${title}"`)
      expect(html).toMatch(new RegExp(`href="/"[^>]*>${home}<`))
    }
  })

  it('still links home when nobody is signed in', async () => {
    now.session = null
    now.locale = 'en'
    const html = await render()
    expect(html).not.toContain('data-shell')
    expect(html).toContain('href="/"')
  })
})
