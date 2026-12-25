// /templates must lead to each template, and a template's sign-up button must keep the chosen template on /join.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildTemplateJoinHref } from '@/components/detail-pages/detail-pages-model'
import { parseMarketingJoinHandoff } from '@/components/join-handoff'
import { WwwTemplatesPage } from '@/components/www-templates-page'

describe('WWW templates to sign-up', () => {
  it.each(['en', 'zh-CN'])('%s /templates links to both template pages', (locale) => {
    const html = renderToStaticMarkup(
      h(WwwTemplatesPage, { locale, adminUrl: 'https://admin.example.test', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    expect(html).toContain('href="/templates/lighting"')
    expect(html).toContain('href="/templates/appliances"')
  })

  it.each(['lighting', 'appliances'])('the %s template button preselects that industry on /join', (slug) => {
    const query = buildTemplateJoinHref(slug).split('?')[1]
    expect(parseMarketingJoinHandoff(query).industry).toBe(slug)
  })

  it('ignores an unknown template value', () => {
    expect(parseMarketingJoinHandoff('template=chemicals').industry).toBeUndefined()
  })
})
