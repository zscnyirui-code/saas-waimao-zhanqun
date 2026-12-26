// The template pages may state no other size for an industry's field dictionary than the shipped industry pack has.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getTemplateDetailBySlug } from '@/components/detail-pages/detail-pages-model'
import { TemplateDetailView } from '@/components/detail-pages/template-detail-view'
import { LIGHTING_PACK } from '../../../packages/industry-packs/src/lighting-pack'

describe.each(['en', 'zh-CN'])('/templates/lighting (%s)', (locale) => {
  it('states no dictionary size other than the shipped lighting pack', () => {
    const template = getTemplateDetailBySlug('lighting', locale)
    if (!template) throw new Error('lighting template is missing')
    const text = renderToStaticMarkup(
      h(TemplateDetailView, { locale, adminUrl: 'https://admin.example.invalid', skipToContentLabel: 'Skip', languageSwitcher: null, template }),
    ).replace(/<[^>]+>/g, '\n')
    expect(text).toContain(template.title)
    const sizes = [...text.matchAll(/(\d+)(?:[-\s]?fields?\b|\s*项[^，。\n]{0,10}(?:字典|矩阵|属性))/gi)].map((m) => Number(m[1]))
    expect(sizes.filter((n) => n !== LIGHTING_PACK.attributes.length)).toEqual([])
  })
})
