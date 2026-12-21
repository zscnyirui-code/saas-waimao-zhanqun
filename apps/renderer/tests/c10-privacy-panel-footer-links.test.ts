// C10-PRIVACY-PANEL 独立锁定验收测试（C10-06 R2）。
// 覆盖：英简工厂（/factory, /zh-CN/factory）与下载页（/downloads, /zh-CN/downloads）的真实页脚链接。
// - 已生成 B11 (/privacy-center) 时，Cookie 设置与数据权利两个入口分别落到同站同语唯一的 #cookies 与 #dsar。
// - 未生成 B11 时，不输出无效悬空 #cookies / #dsar 锚点。
// - 保留普通隐私政策、举报链接与既有 .bt-footer-links 组件样式。

import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, type CompileInput, createStaticSiteRenderer } from '../src/index.ts'

const renderer = createStaticSiteRenderer()

function htmlAtRoute(artifact: CompiledReleaseArtifact, route: string): string {
  const trimmed = route.replace(/^\/+|\/+$/g, '')
  const fileKey = trimmed.length === 0 ? 'index.html' : `${trimmed}/index.html`
  const entry = artifact.files[fileKey]
  if (!entry) throw new Error(`Missing compiled HTML at route "${route}" (file "${fileKey}")`)
  return entry.content
}

function extractFooterLinks(html: string): readonly string[] {
  const footerMatch = html.match(/<div class="bt-footer-links">([\s\S]*?)<\/div>/i)
  const inner = footerMatch?.[1]
  if (!inner) throw new Error('Missing .bt-footer-links in compiled buyer page')
  return [...inner.matchAll(/\bhref="([^"]*)"/gi)].flatMap((m) => (m[1] !== undefined ? [m[1]] : []))
}

function countIdOccurrences(html: string, id: string): number {
  const re = new RegExp(`\\bid=["']${id}["']`, 'gi')
  return [...html.matchAll(re)].length
}

function buildInputWithBuyerPages(includePrivacyCenter: boolean): CompileInput {
  const base = buildDemoCompileInput()
  return {
    ...base,
    site: {
      ...base.site,
      settings: {
        ...base.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
      },
    },
    buyerPages: {
      factory: {
        confirmedMetrics: [{ label: 'Lines', value: '6', detail: 'SMT lines' }],
        qcStages: [{ title: 'IQC', description: 'Incoming inspection' }],
        certifications: [{ name: 'ISO 9001', certificateNo: 'Q-1', issuer: 'TUV', validUntil: '2027-12-31', scopeNote: 'LED lighting' }],
      },
      downloadsFaq: {
        downloads: [{ id: 'd1', title: 'DL-12 datasheet', format: 'PDF', sizeLabel: '1 MB', category: 'Datasheets', href: '/files/dl-12.pdf' }],
        faqs: [{ question: 'What is the MOQ?', answer: '500 pcs.' }],
      },
      ...(includePrivacyCenter
        ? {
            privacyCenter: {
              controllerName: 'Northlight Optoelectronics Ltd.',
              processorName: 'Storefront platform operator',
              subProcessors: [{ name: 'Hosting', purpose: 'Serve pages', region: 'EU', retentionPolicy: '30 days logs' }],
            },
          }
        : {}),
    },
  }
}

describe('C10-PRIVACY-PANEL · 买家页脚 #cookies 与 #dsar 链接与 B11 唯一锚点对齐', () => {
  it('已生成 B11 时，英简工厂与下载页页脚分别落到同站同语唯一的 #cookies 与 #dsar，并保留普通隐私政策与举报链接', () => {
    const artifact = renderer.compileStaticSiteRelease(buildInputWithBuyerPages(true))

    // 同站同语 B11 页面内 #cookies 和 #dsar 各自唯一
    const enPrivacyCenter = htmlAtRoute(artifact, '/privacy-center')
    const zhPrivacyCenter = htmlAtRoute(artifact, '/zh-CN/privacy-center')
    expect(countIdOccurrences(enPrivacyCenter, 'cookies')).toBe(1)
    expect(countIdOccurrences(enPrivacyCenter, 'dsar')).toBe(1)
    expect(countIdOccurrences(zhPrivacyCenter, 'cookies')).toBe(1)
    expect(countIdOccurrences(zhPrivacyCenter, 'dsar')).toBe(1)

    // 英文工厂与下载页
    for (const route of ['/factory', '/downloads']) {
      const html = htmlAtRoute(artifact, route)
      const hrefs = extractFooterLinks(html)
      expect(hrefs).toContain('/privacy')
      expect(hrefs).toContain('/privacy-center#cookies')
      expect(hrefs).toContain('/privacy-center#dsar')
      expect(hrefs).not.toContain('/privacy#cookies')
      expect(hrefs).not.toContain('/privacy#dsar')
      expect(hrefs.some((h) => h.includes('report'))).toBe(true)
      expect(html).toContain('class="bt-footer"')
      expect(html).toContain('class="bt-footer-links"')
    }

    // 简体中文工厂与下载页
    for (const route of ['/zh-CN/factory', '/zh-CN/downloads']) {
      const html = htmlAtRoute(artifact, route)
      const hrefs = extractFooterLinks(html)
      expect(hrefs).toContain('/zh-CN/privacy')
      expect(hrefs).toContain('/zh-CN/privacy-center#cookies')
      expect(hrefs).toContain('/zh-CN/privacy-center#dsar')
      expect(hrefs).not.toContain('/zh-CN/privacy#cookies')
      expect(hrefs).not.toContain('/zh-CN/privacy#dsar')
      expect(hrefs.some((h) => h.includes('report'))).toBe(true)
      expect(html).toContain('class="bt-footer"')
      expect(html).toContain('class="bt-footer-links"')
    }
  })

  it('未生成 B11 时，英简工厂与下载页页脚不提供无效 #cookies 或 #dsar 悬空锚点，同时保留普通隐私政策与举报链接', () => {
    const artifact = renderer.compileStaticSiteRelease(buildInputWithBuyerPages(false))

    expect(artifact.files['privacy-center/index.html']).toBeUndefined()
    expect(artifact.files['zh-CN/privacy-center/index.html']).toBeUndefined()

    for (const route of ['/factory', '/downloads']) {
      const hrefs = extractFooterLinks(htmlAtRoute(artifact, route))
      expect(hrefs).toContain('/privacy')
      expect(hrefs.some((h) => h.endsWith('#cookies') || h.endsWith('#dsar'))).toBe(false)
      expect(hrefs.some((h) => h.includes('report'))).toBe(true)
    }

    for (const route of ['/zh-CN/factory', '/zh-CN/downloads']) {
      const hrefs = extractFooterLinks(htmlAtRoute(artifact, route))
      expect(hrefs).toContain('/zh-CN/privacy')
      expect(hrefs.some((h) => h.endsWith('#cookies') || h.endsWith('#dsar'))).toBe(false)
      expect(hrefs.some((h) => h.includes('report'))).toBe(true)
    }
  })
})
