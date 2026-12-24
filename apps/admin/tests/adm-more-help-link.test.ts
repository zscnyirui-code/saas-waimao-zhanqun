// #63 /more: "Help & support" opens the help center, not the settings page.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'

it.each([
  ['en', 'Help &amp; support'],
  ['zh-CN', '帮助与支持'],
])('links the help entry to the help center (%s)', (locale, label) => {
  const html = renderToStaticMarkup(createElement(MoreGroupedCards, { locale, current: '/more' }))
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => ({ href: m[1], text: String(m[2]) }))
  expect(links.find((l) => l.text.includes(label))?.href).toBe('/help')
})

// The server has no `window`; the first browser render must produce the same HTML or React throws on /more.
it('renders the same first HTML with and without a browser window', () => {
  const render = () => renderToStaticMarkup(createElement(MoreGroupedCards, { locale: 'en', current: '/more' }))
  const server = render()
  vi.stubGlobal('window', { location: { origin: 'https://console.example.test' } })
  const browser = render()
  vi.unstubAllGlobals()
  expect(browser).toBe(server)
})
