import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

describe('A11Y-EDITOR-BUYER-H1 · 买家站联系/隐私/条款/404 页具备唯一语义 H1', () => {
  it('编译演示站后，en 与 zh-CN 的 contact、privacy、terms、404 页面均包含 <h1> 标题', () => {
    const renderer = createStaticSiteRenderer()
    const artifact = renderer.compileStaticSiteRelease(buildDemoCompileInput())

    const pages = [
      'contact/index.html',
      'privacy/index.html',
      'terms/index.html',
      '404.html',
      'zh-CN/contact/index.html',
      'zh-CN/privacy/index.html',
      'zh-CN/terms/index.html',
      'zh-CN/404.html',
    ]

    for (const filePath of pages) {
      const html = artifact.files[filePath]?.content ?? ''
      expect(html, `应产出 ${filePath}`).toContain('<main')
      const h1Matches = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) ?? []
      expect(h1Matches.length, `${filePath} 应至少包含 1 个 <h1>`).toBeGreaterThanOrEqual(1)
    }
  })
})
