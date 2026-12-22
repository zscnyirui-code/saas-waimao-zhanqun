// C10-FORM-PRIVACY-POLICY-LINKS 独立验收锁定测试（PR #324 补登收口）。
// 覆盖：默认语言与非默认语言（en / zh-CN / zh-TW）下，真实编译产物及独立买家表单模块中的
// 隐私政策链接、同源表单 action 与显式同意复选框约束，确保本站本语言、不跨站外跳、不回退错语言。

import { describe, expect, it } from 'vitest'
import { buildT01LightingCompileInput } from '../src/builtin-template-t01.ts'
import { createBuyerBasketFlowModel, renderBuyerBasketFlowPage } from '../src/buyer-basket-flow-states.ts'
import { renderBuyerChatWidgetHtml } from '../src/buyer-chat-widget.ts'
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

function extractFooterLegalHrefs(html: string): readonly { readonly href: string; readonly label: string }[] {
  const m = html.match(/<div class="(?:footer-legal|bt-footer-links)">([\s\S]*?)<\/div>/i)
  if (!m?.[1]) throw new Error('Missing .footer-legal or .bt-footer-links in compiled page')
  return [...m[1].matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)].map((match) => ({
    href: match[1] ?? '',
    label: (match[2] ?? '').replace(/<[^>]*>/g, '').trim(),
  }))
}

function extractBuyerFooterLinks(html: string): readonly string[] {
  const m = html.match(/<div class="bt-footer-links">([\s\S]*?)<\/div>/i)
  if (!m?.[1]) throw new Error('Missing .bt-footer-links in compiled buyer page')
  return [...m[1].matchAll(/\bhref="([^"]*)"/gi)].flatMap((match) => (match[1] !== undefined ? [match[1]] : []))
}

function assertSameOriginPath(href: string, context: string): void {
  expect(href, context).toMatch(/^\//)
  expect(href, context).not.toMatch(/^\/\//)
  expect(href, context).not.toMatch(/^https?:\/\//i)
  expect(href, context).not.toMatch(/^javascript:/i)
}

function buildMultiLocaleBuyerPagesInput(includePrivacyCenter: boolean): CompileInput {
  const base = buildT01LightingCompileInput({ locales: ['en', 'zh-CN', 'zh-TW'], defaultLocale: 'en' })
  return {
    ...base,
    buyerPages: {
      factory: {
        confirmedMetrics: [{ label: 'Production Lines', value: '8', detail: 'SMT lines' }],
        qcStages: [{ title: 'IQC', description: 'Incoming material inspection' }],
        certifications: [{ name: 'ISO 9001', certificateNo: 'Q-2026-01', issuer: 'TUV', validUntil: '2028-12-31', scopeNote: 'LED luminaires' }],
      },
      downloadsFaq: {
        downloads: [{ id: 'dl-1', title: 'Technical Datasheet', format: 'PDF', sizeLabel: '2.1 MB', category: 'Datasheets', href: '/files/datasheet.pdf' }],
        faqs: [{ question: 'What is the lead time?', answer: '15 business days.' }],
      },
      ...(includePrivacyCenter
        ? {
            privacyCenter: {
              controllerName: 'Luminaire Co. Ltd.',
              processorName: 'Storefront platform operator',
              subProcessors: [{ name: 'Hosting', purpose: 'Serve static pages', region: 'EU', retentionPolicy: '30 days' }],
            },
          }
        : {}),
    },
  }
}

describe('C10-FORM-PRIVACY-POLICY-LINKS · 买家表单与页脚隐私政策本站本语言链接核验', () => {
  it('T01 三语站点（en / zh-CN / zh-TW）在全部含表单页面上，隐私政策链接均指向本站本语言已发布隐私页且文案本地化', () => {
    const input = buildT01LightingCompileInput({ locales: ['en', 'zh-CN', 'zh-TW'], defaultLocale: 'en' })
    const artifact = renderer.compileStaticSiteRelease(input)

    const cases = [
      { locale: 'en', expectedPrivacyHref: '/privacy', expectedLabel: 'Privacy Policy', prefix: '' },
      { locale: 'zh-CN', expectedPrivacyHref: '/zh-CN/privacy', expectedLabel: '隐私政策', prefix: '/zh-CN' },
      { locale: 'zh-TW', expectedPrivacyHref: '/zh-TW/privacy', expectedLabel: '隱私權政策', prefix: '/zh-TW' },
    ] as const

    for (const c of cases) {
      // 目标隐私政策页真实存在
      const privacyHtml = htmlAtRoute(artifact, c.expectedPrivacyHref)
      expect(privacyHtml).toContain(`lang="${c.locale}"`)

      // 查找当前语言下所有包含 <form ...> 的已编译页面
      const formRoutes = Object.keys(artifact.files)
        .filter((k) => k.endsWith('index.html'))
        .map((k) => (k === 'index.html' ? '/' : `/${k.slice(0, -'/index.html'.length)}`))
        .filter((route) => {
          if (c.prefix === '') {
            return !route.startsWith('/zh-CN') && !route.startsWith('/zh-TW')
          }
          return route === c.prefix || route.startsWith(`${c.prefix}/`)
        })
        .filter((route) => /<form\b/i.test(htmlAtRoute(artifact, route)))

      expect(formRoutes.length, `locale=${c.locale} should compile at least one form page`).toBeGreaterThan(0)

      for (const route of formRoutes) {
        const html = htmlAtRoute(artifact, route)
        const legalLinks = extractFooterLegalHrefs(html)
        const privacyLink = legalLinks.find((l) => l.href.endsWith('/privacy') || l.href === '/privacy')

        expect(privacyLink, `route=${route} missing privacy link`).toBeDefined()
        if (!privacyLink) continue
        assertSameOriginPath(privacyLink.href, `route=${route} privacy href`)
        expect(privacyLink.href, `route=${route} must link to current locale privacy page`).toBe(c.expectedPrivacyHref)
        expect(privacyLink.label, `route=${route} privacy label should match locale`).toBe(c.expectedLabel)

        // 核验表单同源 action 与显式同意 checkbox 必填
        const formMatches = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)]
        for (const fm of formMatches) {
          const attrs = fm[1] ?? ''
          const body = fm[2] ?? ''
          const actionMatch = attrs.match(/\baction="([^"]*)"/i)
          if (actionMatch?.[1]) {
            assertSameOriginPath(actionMatch[1], `route=${route} form action`)
          }
          const consentMatch = body.match(/<input\b[^>]*name="(?:consent|marketing_consent)"[^>]*>/i)
          if (consentMatch?.[0]) {
            expect(consentMatch[0], `route=${route} consent checkbox must be required`).toMatch(/\brequired\b/i)
          }
        }
      }
    }
  })

  it('当默认语言切换为非英文（zh-CN）时，隐私政策链接遵循默认语无前缀、非默认语带前缀规则且不回退错语言', () => {
    const base = buildT01LightingCompileInput({ locales: ['zh-CN', 'en', 'zh-TW'], defaultLocale: 'zh-CN' })
    const artifact = renderer.compileStaticSiteRelease(base)

    const cases = [
      { route: '/contact', expectedPrivacyHref: '/privacy', expectedLabel: '隐私政策' },
      { route: '/en/contact', expectedPrivacyHref: '/en/privacy', expectedLabel: 'Privacy Policy' },
      { route: '/zh-TW/contact', expectedPrivacyHref: '/zh-TW/privacy', expectedLabel: '隱私權政策' },
    ] as const

    for (const c of cases) {
      expect(htmlAtRoute(artifact, c.expectedPrivacyHref)).toBeTruthy()
      const contactHtml = htmlAtRoute(artifact, c.route)
      const legalLinks = extractFooterLegalHrefs(contactHtml)
      const privacyLink = legalLinks.find((l) => l.href.endsWith('/privacy') || l.href === '/privacy')

      expect(privacyLink, `route=${c.route}`).toBeDefined()
      if (!privacyLink) continue
      assertSameOriginPath(privacyLink.href, `route=${c.route}`)
      expect(privacyLink.href).toBe(c.expectedPrivacyHref)
      expect(privacyLink.label).toBe(c.expectedLabel)
    }
  })

  it('买家工厂与下载页（/factory、/downloads）在 en / zh-CN / zh-TW 三语下，隐私政策链接及 B11 锚点均同站同语且无悬空', () => {
    const artifactWithB11 = renderer.compileStaticSiteRelease(buildMultiLocaleBuyerPagesInput(true))
    for (const { prefix, privacyHref, centerHref } of [
      { prefix: '', privacyHref: '/privacy', centerHref: '/privacy-center' },
      { prefix: '/zh-CN', privacyHref: '/zh-CN/privacy', centerHref: '/zh-CN/privacy-center' },
      { prefix: '/zh-TW', privacyHref: '/zh-TW/privacy', centerHref: '/zh-TW/privacy-center' },
    ]) {
      for (const page of ['/factory', '/downloads']) {
        const route = `${prefix}${page}`
        const hrefs = extractBuyerFooterLinks(htmlAtRoute(artifactWithB11, route))
        expect(hrefs, route).toContain(privacyHref)
        expect(hrefs, route).toContain(`${centerHref}#cookies`)
        expect(hrefs, route).toContain(`${centerHref}#dsar`)
        expect(hrefs, route).not.toContain(`${privacyHref}#cookies`)
        expect(hrefs, route).not.toContain(`${privacyHref}#dsar`)
        for (const h of hrefs) {
          assertSameOriginPath(h, `${route} footer link`)
        }
      }
    }

    const artifactWithoutB11 = renderer.compileStaticSiteRelease(buildMultiLocaleBuyerPagesInput(false))
    for (const { prefix, privacyHref } of [
      { prefix: '', privacyHref: '/privacy' },
      { prefix: '/zh-CN', privacyHref: '/zh-CN/privacy' },
      { prefix: '/zh-TW', privacyHref: '/zh-TW/privacy' },
    ]) {
      for (const page of ['/factory', '/downloads']) {
        const route = `${prefix}${page}`
        const hrefs = extractBuyerFooterLinks(htmlAtRoute(artifactWithoutB11, route))
        expect(hrefs, route).toContain(privacyHref)
        expect(hrefs.some((h) => h.endsWith('#cookies') || h.endsWith('#dsar'))).toBe(false)
      }
    }
  })

  it('独立多品询盘车页（renderBuyerBasketFlowPage）在 en / zh-CN / zh-TW 下默认链接本站本语言隐私页，且拒绝外部/伪协议 privacyHref 注入', () => {
    const cases = [
      { locale: 'en' as const, expected: '/privacy' },
      { locale: 'zh-CN' as const, expected: '/zh-CN/privacy' },
      { locale: 'zh-TW' as const, expected: '/zh-TW/privacy' },
    ]

    for (const c of cases) {
      const model = createBuyerBasketFlowModel({ locale: c.locale, state: 'edit' })
      const cleanPage = renderBuyerBasketFlowPage(model, {
        brandName: 'Test Store',
        legalEntityName: 'Test Store Ltd.',
        defaultLocale: 'en',
      })
      expect(cleanPage.html).toContain(`href="${c.expected}"`)
      expect(cleanPage.html).toMatch(/<form\b[^>]*action="\/_api\/inquiry"[^>]*data-buyer-basket-form="true"/i)
      expect(cleanPage.html).toMatch(/<input\b[^>]*id="buyer-basket-consent"[^>]*name="consentAccepted"[^>]*type="checkbox"[^>]*required/i)

      for (const hostileHref of ['https://evil.example/privacy', '//evil.example/privacy', 'javascript:alert(1)']) {
        const sanitized = renderBuyerBasketFlowPage(model, {
          brandName: 'Test Store',
          legalEntityName: 'Test Store Ltd.',
          defaultLocale: 'en',
          privacyHref: hostileHref,
        })
        expect(sanitized.html).not.toContain(hostileHref)
        expect(sanitized.html).toContain(`href="${c.expected}"`)
      }
    }
  })

  it('聊天留资浮窗（renderBuyerChatWidgetHtml）表单提交同源 /_api/inquiry 且显式同意复选框必填', () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const html = renderBuyerChatWidgetHtml({
        locale,
        launcherLabel: 'Chat',
        welcomeMessage: 'How can we help?',
      })
      expect(html).toContain(`data-locale="${locale}"`)
      expect(html).toMatch(/<form\b[^>]*method="post"[^>]*action="\/_api\/inquiry"[^>]*data-chat-lead-form="true"/i)
      expect(html).toMatch(/<input\b[^>]*id="buyer-chat-lead-consent"[^>]*name="consent"[^>]*type="checkbox"[^>]*required/i)
    }
  })

  it('Demo 站点默认编译（en / zh-CN）在全部含表单页面上，隐私政策链接均指向本站本语言且不跨站', () => {
    const artifact = renderer.compileStaticSiteRelease(buildDemoCompileInput())
    for (const { route, expectedHref } of [
      { route: '/', expectedHref: '/privacy' },
      { route: '/zh-CN', expectedHref: '/zh-CN/privacy' },
    ]) {
      const html = htmlAtRoute(artifact, route)
      const legalLinks = extractFooterLegalHrefs(html)
      const privacyLink = legalLinks.find((l) => l.href.endsWith('/privacy') || l.href === '/privacy')
      expect(privacyLink, `route=${route}`).toBeDefined()
      if (!privacyLink) continue
      assertSameOriginPath(privacyLink.href, `route=${route}`)
      expect(privacyLink.href).toBe(expectedHref)
    }
  })
})
