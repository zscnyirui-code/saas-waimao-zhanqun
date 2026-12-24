import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { STATIC_HELP_ARTICLE_SLUGS } from '../src/components/detail-pages/detail-pages-model'
import { WwwHelpPage } from '../src/components/www-help-page'

describe('/help index', () => {
  it.each(['en', 'zh-CN'])('links to every help article (%s)', (locale) => {
    const html = renderToStaticMarkup(
      createElement(WwwHelpPage, { locale, adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    for (const slug of STATIC_HELP_ARTICLE_SLUGS) expect(html).toContain(`href="/help/${slug}"`)
  })
})
