// /status must not list fewer suppliers than the DPA: it shows the DPA subprocessor clause from the same messages.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'
import { WwwStatusPage } from '../src/components/www-status-page'

describe.each([
  ['en', en],
  ['zh-CN', zh],
] as const)('subprocessor list (%s)', (locale, messages) => {
  it('shows every paragraph of the DPA subprocessor clause', () => {
    const clause = messages.pages.legal.docs.dpa.sections[4]
    expect(clause?.body[0]).toContain('Resend')
    const html = renderToStaticMarkup(
      createElement(WwwStatusPage, { locale, adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    for (const paragraph of clause?.body ?? []) expect(html).toContain(renderToStaticMarkup(createElement('p', null, paragraph)).slice(3, -4))
  })
})
