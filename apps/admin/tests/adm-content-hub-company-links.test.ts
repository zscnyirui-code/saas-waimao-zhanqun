import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ContentWorkbench } from '@/app/content/content-workbench'

// The company and glossary pages had no inbound link, so a merchant could only reach them by typing the URL.
describe('/content links to the company content pages', () => {
  it.each(['en', 'zh-CN'] as const)('links brand, company and glossary (%s)', (locale) => {
    const html = renderToStaticMarkup(createElement(ContentWorkbench, { locale }))
    for (const href of ['/content/brand', '/content/company', '/content/glossary']) expect(html).toContain(`href="${href}"`)
  })
})
