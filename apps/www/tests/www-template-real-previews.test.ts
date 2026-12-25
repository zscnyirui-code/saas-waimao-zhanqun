// Template detail pages show real renderer screenshots, and pages promise no preset or template provisioning that does not exist.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getTemplateDetailBySlug } from '../src/components/detail-pages/detail-pages-model'
import { TemplateDetailView } from '../src/components/detail-pages/template-detail-view'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'

describe('template detail previews', () => {
  for (const slug of ['lighting', 'appliances'] as const) {
    it(`${slug} shows existing screenshots`, () => {
      const template = getTemplateDetailBySlug(slug, 'en')
      if (!template) throw new Error(`missing template ${slug}`)
      const html = renderToStaticMarkup(
        h(TemplateDetailView, { locale: 'en', adminUrl: 'http://localhost:3100', skipToContentLabel: 'Skip', languageSwitcher: null, template }),
      )
      const sources = [...html.matchAll(/<img[^>]*?\ssrc="(\/showcase\/[^"]+)"/g)].map((m) => m[1] as string)
      expect(sources.length).toBeGreaterThanOrEqual(2)
      for (const src of sources) expect(existsSync(join(__dirname, '../public', src))).toBe(true)
    })
  }

  it('claims no preset or template provisioning', () => {
    const detail = ['en', 'zh-CN'].map((l) => readFileSync(join(__dirname, `../src/components/detail-pages/messages.${l}.json`), 'utf8'))
    const text = JSON.stringify([en.pages, zh.pages]) + detail.join('')
    expect(text).not.toMatch(/Pre-configured on onboarding|Presets initialize|开户默认预置|初始化工作台|with this layout/)
  })
})
