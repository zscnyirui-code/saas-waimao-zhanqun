import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WwwLegalPage } from '@/components/www-legal-page'
import en from '../src/components/messages/en.json'
import zh from '../src/components/messages/zh-CN.json'

const VERSIONS = { terms: 'v2.0', privacy: 'v2.0', dpa: 'v2.0', aup: 'v1.1' } as const

describe('published legal texts', () => {
  it.each(Object.entries(VERSIONS))('/legal/%s shows %s and every section in both languages', (slug, version) => {
    for (const [locale, messages] of [
      ['en', en],
      ['zh-CN', zh],
    ] as const) {
      const doc = messages.pages.legal.docs[slug as keyof typeof VERSIONS]
      const html = renderToStaticMarkup(
        h(WwwLegalPage, { locale, docSegments: [slug], adminUrl: 'https://admin.example.test', skipToContentLabel: 'skip', languageSwitcher: null }),
      )
      expect(doc.version).toBe(version)
      expect(html).toContain(`${version} · `)
      expect(html.match(/<section><h2/g)).toHaveLength(doc.sections.length)
      expect(html).toContain('privacy@residential-agent.com')
    }
  })

  it('name Resend as the email subprocessor and carry no placeholder contact', () => {
    for (const messages of [en, zh]) {
      expect(JSON.stringify(messages.pages.legal.docs.dpa)).toContain('Resend')
      expect(JSON.stringify(messages.pages.legal)).not.toContain('AWS SES')
      expect(JSON.stringify(messages)).not.toContain('platform-example.com')
    }
  })
})
