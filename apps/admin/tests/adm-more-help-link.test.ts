// #63 /more: "Help & support" opens the help center, not the settings page.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'

it.each([
  ['en', 'Help &amp; support'],
  ['zh-CN', '帮助与支持'],
])('links the help entry to the help center (%s)', (locale, label) => {
  const html = renderToStaticMarkup(createElement(MoreGroupedCards, { locale, current: '/more' }))
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => ({ href: m[1], text: String(m[2]) }))
  expect(links.find((l) => l.text.includes(label))?.href).toBe('/help')
})
