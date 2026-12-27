// An article written in Markdown reads as formatted text on the public help page, never as raw marks or raw HTML.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/help', useRouter: () => ({ push() {}, refresh() {} }) }))

import { PublishedHelpArticleView } from '../src/components/detail-pages/help-article-detail-view'
import { helpExcerpt } from '../src/server/help-articles'

const BODY = [
  '## Open the inbox',
  'Choose **Inquiries** in the menu, then read [the guide](/help/inbox) or [our site](https://example.com/a).',
  '',
  'Then open [your domains](/site/domains).',
  '- First step',
  '- Second step',
  '1. One',
  '[bad](javascript:alert(1)) <img src=x onerror=alert(1)> [away](//evil.test)',
].join('\n')

describe('public help article', () => {
  it('renders headings, bold, lists, safe links and paragraphs', () => {
    const html = renderToStaticMarkup(
      createElement(PublishedHelpArticleView, {
        locale: 'en',
        adminUrl: 'https://admin.example.test',
        skipToContentLabel: 'Skip',
        languageSwitcher: null,
        article: { title: 'Inbox', body: BODY },
      }),
    )
    const body = html.slice(html.indexOf('</h1>'), html.indexOf('</article>'))
    expect(body).toMatch(/<h2[^>]*>Open the inbox<\/h2>/)
    expect(body).toMatch(/<strong[^>]*>Inquiries<\/strong>/)
    expect(body).toMatch(/<a[^>]*href="\/help\/inbox"[^>]*>the guide<\/a>/)
    expect(body).toMatch(/<a[^>]*href="https:\/\/example.com\/a"[^>]*>our site<\/a>/)
    expect(body).toMatch(/<a[^>]*href="https:\/\/admin.example.test\/site\/domains"[^>]*>your domains<\/a>/)
    expect(body).toMatch(/<ul[^>]*><li[^>]*>First step<\/li><li[^>]*>Second step<\/li><\/ul><ol[^>]*><li[^>]*>One<\/li><\/ol>/)
    expect(body).not.toContain('##')
    expect(body).not.toContain('**')
    expect(body).not.toContain('href="javascript:')
    expect(body).not.toContain('href="//evil.test"')
    expect(body).not.toContain('<img')
    expect(body).toContain('&lt;img src=x')
  })

  it('describes the page without the marks', () => {
    expect(helpExcerpt(BODY)).toContain('Open the inbox Choose Inquiries in the menu, then read the guide')
  })
})
