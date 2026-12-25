// The Chinese template pages use Chinese category and style names.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getTemplateDetailBySlug } from '../src/components/detail-pages/detail-pages-model'
import { WwwTemplatesPage } from '../src/components/www-templates-page'

const ENGLISH_NAMES = /Lighting ·|Appliances ·|Warm Architectural|Midnight Technical/

describe('template names in Chinese', () => {
  it('/templates', () => {
    const html = renderToStaticMarkup(
      createElement(WwwTemplatesPage, { locale: 'zh-CN', adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    expect(html).not.toMatch(ENGLISH_NAMES)
    expect(html).toContain('温暖建筑')
  })

  it.each(['lighting', 'appliances'])('/templates/%s', (slug) => {
    expect(JSON.stringify(getTemplateDetailBySlug(slug, 'zh-CN'))).not.toMatch(ENGLISH_NAMES)
  })
})
