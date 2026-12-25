// I7-01: /cases promises that "every specification dictionary, document parser and compliance check listed below is
// built into the platform", so its figures and file types must match the shipped lighting pack and the upload parser.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WwwCasesPage } from '@/components/www-cases-page'
import { WwwFeaturesPage } from '@/components/www-features-page'
import { LIGHTING_PACK } from '../../../packages/industry-packs/src/lighting-pack'
import { SUPPORTED_UPLOAD_FORMATS } from '../../parser/src/types'

const props = (locale: string) => ({ locale, adminUrl: 'https://admin.example.invalid', skipToContentLabel: 'Skip', languageSwitcher: null })
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, '\n')
    .replaceAll('&amp;', '&')
    .replace(/\n+/g, '\n')

describe.each(['en', 'zh-CN'] as const)('/cases and /features claims (%s)', (locale) => {
  const cases = textOf(renderToStaticMarkup(h(WwwCasesPage, props(locale))))
  const features = textOf(renderToStaticMarkup(h(WwwFeaturesPage, props(locale))))

  it('states no other size for the lighting field dictionary than the shipped pack has', () => {
    const sizes = [...cases.matchAll(/(\d+)\s*(?:-field|fields|项[^，。\n]{0,8}属性)/gi)].map((m) => Number(m[1]))
    expect(sizes.filter((n) => n !== LIGHTING_PACK.attributes.length)).toEqual([])
  })

  it('does not promise to parse photometric files, which uploads refuse', () => {
    expect(SUPPORTED_UPLOAD_FORMATS as readonly string[]).not.toContain('ies')
    expect(SUPPORTED_UPLOAD_FORMATS as readonly string[]).not.toContain('ldt')
    const promise =
      locale === 'en'
        ? /(?<!not )(?<!cannot )\b(?:pars\w+|upload\w*)\b[^.\n]*(?:IES|LDT|photometric)/gi
        : /(?<!不)(?<!不能)(?:解析|上传)[^。；\n]*?(?:IES|LDT|配光)|配光文件[^。；\n]*解析/g
    expect(cases.match(promise) ?? []).toEqual([])
    expect(features.match(promise) ?? []).toEqual([])
    // The row that lists what the parser reads: the lighting cell follows the row title
    const lines = cases.split('\n').map((l) => l.trim())
    const cell = lines[lines.indexOf(locale === 'en' ? 'Source Document Parsing' : '原始资料解析输入') + 1]
    expect(cell).toMatch(/PDF/)
    expect(cell).not.toMatch(/IES|LDT/)
  })

  it('does not label CRI as colour temperature', () => {
    expect(cases.match(/色温\s*CRI|colou?r temperature \(?CRI/gi) ?? []).toEqual([])
  })
})
