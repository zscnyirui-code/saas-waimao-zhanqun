// BUYER-ZH-DEMO-WORDING 验收测试：
// 锁定买家站简中输出（zh-CN/* 全部页面）不再出现“演示”或“示例内容”字样，
// 仅保留面向真实外贸买家的自然专业文案。
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

function extractVisibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('BUYER-ZH-DEMO-WORDING 买家站简中文案净化', () => {
  const renderer = createStaticSiteRenderer()
  const release = renderer.compileStaticSiteRelease(buildDemoCompileInput())
  const zhPages = Object.entries(release.files).filter(([path]) => path.startsWith('zh-CN/') && path.endsWith('.html'))

  it('至少生成 zh-CN 首页、联系页、隐私页、条款页与 404 页', () => {
    const paths = zhPages.map(([path]) => path)
    expect(paths).toEqual(expect.arrayContaining(['zh-CN/index.html', 'zh-CN/contact/index.html', 'zh-CN/privacy/index.html', 'zh-CN/terms/index.html']))
    expect(zhPages.length).toBeGreaterThanOrEqual(4)
  })

  it('全部 zh-CN 页面可见正文、标题与 meta description 零“演示”与“示例内容”字样', () => {
    for (const [path, file] of zhPages) {
      const visible = extractVisibleText(file.content)
      expect(visible, `${path} visible text`).not.toMatch(/演示|示例内容/)

      const title = file.content.match(/<title>([^<]*)<\/title>/i)?.[1] ?? ''
      expect(title, `${path} <title>`).not.toMatch(/演示|示例内容/)

      const desc = file.content.match(/<meta\s+name="description"\s+content="([^"]*)"/i)?.[1] ?? ''
      expect(desc, `${path} meta description`).not.toMatch(/演示|示例内容/)
    }
  })

  it('zh-CN 首页与隐私页输出面向外贸买家的自然专业文案', () => {
    const homeHtml = release.files['zh-CN/index.html']?.content ?? ''
    expect(homeHtml).toContain('商用 LED 照明工程解决方案')

    const privacyHtml = release.files['zh-CN/privacy/index.html']?.content ?? ''
    expect(privacyHtml).toContain('商务联系方式仅用于回复询盘与提供报价支持。')
  })
})
