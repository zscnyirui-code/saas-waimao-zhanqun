// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableJavaScriptFileLoading":true,"disableCSSFileLoading":true,"enableJavaScriptEvaluation":false,"handleDisabledFileLoadingAsSuccess":true}}
// C10-REPORT-ENTRY 独立验收测试（J2-03 先锁）：
// 同版英简首页（/、/zh-CN）与商品目录（/products、/zh-CN/products），沿真实页脚举报链接打开本站同语种可读说明页：
// 明确暂未提交、未受理，说明当前可用步骤，复用原组件与样式，保留隐私链接，能取消返回原页；
// 不采集信息、不触发写入或外发、不模拟成功，且拒绝跨站或自环回跳参数。

import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

interface MinimalElement {
  readonly tagName: string
  readonly textContent: string | null
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  querySelector(selector: string): MinimalElement | null
  querySelectorAll(selector: string): Iterable<MinimalElement>
}

interface MinimalDocument {
  readonly documentElement: MinimalElement
  readonly body: MinimalElement
  querySelector(selector: string): MinimalElement | null
  querySelectorAll(selector: string): Iterable<MinimalElement>
}

interface MinimalDomParser {
  new (): {
    parseFromString(html: string, mimeType: 'text/html'): MinimalDocument
  }
}

function parseHtml(html: string): MinimalDocument {
  const Parser = (globalThis as unknown as { DOMParser: MinimalDomParser }).DOMParser
  return new Parser().parseFromString(html, 'text/html')
}

const HOST = 'c10report.sites.platform.local'
const BASE_URL = `https://${HOST}`

function buildUnifiedCompileInput(): CompileInput {
  const demo = buildDemoCompileInput()
  return {
    ...demo,
    baseUrl: BASE_URL,
    trustLevel: 'T1',
    site: {
      ...demo.site,
      settings: {
        ...demo.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
      },
    },
    buyerPages: {
      brandName: 'Northlight Lighting',
      legalEntityName: 'Northlight Optoelectronics Co., Ltd.',
      catalog: {
        categories: [{ id: 'cat-highbay', name: 'High Bay Lights', count: 1 }],
        products: [
          {
            id: 'prod-hb-150',
            sku: 'HB-150W',
            name: '150W Industrial LED High Bay',
            categoryPath: ['High Bay Lights'],
            certifications: ['CE', 'RoHS'],
            moqLabel: 'MOQ 100 pcs',
            detailHref: '/inquiry',
          },
        ],
      },
    },
  }
}

async function createPublishedStorefront(input: CompileInput): Promise<{
  readonly artifact: CompiledReleaseArtifact
  readonly worker: ReturnType<typeof createStorefrontWorker>
}> {
  const renderer = createStaticSiteRenderer()
  const artifact = renderer.compileStaticSiteRelease(input)
  const runtime = createPlatformBackendRuntime()

  runtime.siteEngine.allocatePlatformSubdomain(input.tenantId, 'c10report')
  const { storagePrefix } = await runtime.siteEngine.publishStaticRelease({
    tenantId: input.tenantId,
    releaseId: input.releaseId,
    trustLevel: input.trustLevel,
    servingState: 'NORMAL',
    redirectMap: {},
    files: artifact.files,
  })
  await runtime.adapters.edgeKv.putRoute({
    hostname: HOST,
    tenantId: input.tenantId,
    releaseId: input.releaseId,
    storagePrefix,
  })

  return {
    artifact,
    worker: createStorefrontWorker({ runtime }),
  }
}

async function fetchHtml(
  worker: ReturnType<typeof createStorefrontWorker>,
  pathAndSearch: string,
): Promise<{ status: number; html: string; contentType: string }> {
  const res = await worker.fetch(new Request(`${BASE_URL}${pathAndSearch}`, { method: 'GET' }))
  return {
    status: res.status,
    html: await res.text(),
    contentType: res.headers.get('content-type') ?? '',
  }
}

async function executeReportPageScripts(params: {
  readonly worker: ReturnType<typeof createStorefrontWorker>
  readonly doc: MinimalDocument
  readonly pageUrl: string
  readonly referrer?: string
  readonly onNetworkAttempt: () => void
  readonly onStorageWrite: () => void
}): Promise<void> {
  const scripts = [...params.doc.querySelectorAll('script')]
  for (const script of scripts) {
    const typeAttr = (script.getAttribute('type') ?? '').trim().toLowerCase()
    if (typeAttr === 'application/ld+json') continue
    const src = script.getAttribute('src')
    expect(src, 'report guidance page must not contain inline executable scripts').toBeTruthy()
    if (!src) continue
    expect(src.startsWith('/assets/'), `unexpected external script src: ${src}`).toBe(true)

    const jsRes = await params.worker.fetch(new Request(`${BASE_URL}${src}`, { method: 'GET' }))
    expect(jsRes.status).toBe(200)
    const code = await jsRes.text()

    const parsedUrl = new URL(params.pageUrl)
    const windowMock = {
      location: {
        href: parsedUrl.href,
        origin: parsedUrl.origin,
        pathname: parsedUrl.pathname,
        search: parsedUrl.search,
        hash: parsedUrl.hash,
      },
      document: {
        referrer: params.referrer ?? '',
        querySelector: params.doc.querySelector.bind(params.doc),
        querySelectorAll: params.doc.querySelectorAll.bind(params.doc),
      },
      URL,
      URLSearchParams,
      fetch: () => {
        params.onNetworkAttempt()
        throw new Error('report guidance page must not trigger fetch')
      },
      XMLHttpRequest: function ForbiddenXhr() {
        params.onNetworkAttempt()
        throw new Error('report guidance page must not trigger XMLHttpRequest')
      },
      navigator: {
        sendBeacon: () => {
          params.onNetworkAttempt()
          return false
        },
      },
      localStorage: {
        getItem: () => null,
        setItem: () => params.onStorageWrite(),
      },
      sessionStorage: {
        getItem: () => null,
        setItem: () => params.onStorageWrite(),
      },
    }

    runInNewContext(code, {
      window: windowMock,
      document: windowMock.document,
      location: windowMock.location,
      URL,
      URLSearchParams,
      fetch: windowMock.fetch,
      XMLHttpRequest: windowMock.XMLHttpRequest,
      navigator: windowMock.navigator,
      localStorage: windowMock.localStorage,
      sessionStorage: windowMock.sessionStorage,
    })
  }
}

describe('C10-REPORT-ENTRY · 页脚同语种举报说明与原页返回闭环', () => {
  it('同版英简首页与商品目录沿真实页脚举报链接打开同语种可读说明页，明示暂未提交未受理与当前步骤，保留隐私链接并能取消返回原页', async () => {
    const input = buildUnifiedCompileInput()
    const { artifact, worker } = await createPublishedStorefront(input)

    const entryCases = [
      {
        originPath: '/',
        locale: 'en',
        expectedReportLabel: 'Report this site',
        expectedPrivacyPath: '/privacy',
        expectedHomePath: '/',
        assertNotSubmitted(text: string) {
          expect(text).toMatch(/no report has been submitted/i)
          expect(text).toMatch(/not[\s\w-]*accepted|does not record/i)
        },
      },
      {
        originPath: '/zh-CN',
        locale: 'zh-CN',
        expectedReportLabel: '举报此网站',
        expectedPrivacyPath: '/zh-CN/privacy',
        expectedHomePath: '/zh-CN',
        assertNotSubmitted(text: string) {
          expect(text).toContain('暂未提交')
          expect(text).toMatch(/未进入受理|未受理/)
        },
      },
      {
        originPath: '/products',
        locale: 'en',
        expectedReportLabel: 'Report this site',
        expectedPrivacyPath: '/privacy',
        expectedHomePath: '/',
        assertNotSubmitted(text: string) {
          expect(text).toMatch(/no report has been submitted/i)
          expect(text).toMatch(/not[\s\w-]*accepted|does not record/i)
        },
      },
      {
        originPath: '/zh-CN/products',
        locale: 'zh-CN',
        expectedReportLabel: '举报此网站',
        expectedPrivacyPath: '/zh-CN/privacy',
        expectedHomePath: '/zh-CN',
        assertNotSubmitted(text: string) {
          expect(text).toContain('暂未提交')
          expect(text).toMatch(/未进入受理|未受理/)
        },
      },
    ] as const

    const sitemapXml = artifact.files['sitemap.xml']?.content ?? ''
    expect(sitemapXml).not.toContain('/report-site')

    for (const tc of entryCases) {
      const originRes = await fetchHtml(worker, tc.originPath)
      expect(originRes.status, tc.originPath).toBe(200)
      expect(originRes.contentType).toContain('text/html')

      const originDoc = parseHtml(originRes.html)
      expect(originDoc.documentElement.getAttribute('lang')).toBe(tc.locale)

      const footer = originDoc.querySelector('footer')
      expect(footer, `${tc.originPath} missing <footer>`).not.toBeNull()
      if (!footer) continue

      const footerLinks = [...footer.querySelectorAll('a')]
      const privacyFooterLink = footerLinks.find((a) => (a.getAttribute('href') ?? '').split('#')[0] === tc.expectedPrivacyPath)
      expect(privacyFooterLink, `${tc.originPath} footer must preserve privacy link ${tc.expectedPrivacyPath}`).toBeDefined()

      const reportFooterLink = footerLinks.find((a) => (a.textContent ?? '').trim() === tc.expectedReportLabel)
      expect(reportFooterLink, `${tc.originPath} footer must have localized report link "${tc.expectedReportLabel}"`).toBeDefined()
      const reportHref = reportFooterLink?.getAttribute('href') ?? ''
      expect(reportHref.startsWith('/'), `${tc.originPath} reportHref must be same-site relative path`).toBe(true)
      expect(reportHref.startsWith('/_api/'), `${tc.originPath} reportHref must not hit unimplemented /_api/ route`).toBe(false)

      // 沿真实页脚链接打开举报说明页
      const reportRes = await fetchHtml(worker, reportHref)
      expect(reportRes.status, `${tc.originPath} -> ${reportHref}`).toBe(200)
      expect(reportRes.contentType).toContain('text/html')

      const reportDoc = parseHtml(reportRes.html)
      expect(reportDoc.documentElement.getAttribute('lang')).toBe(tc.locale)

      // noindex 且复用站点外壳与法律说明组件样式
      const robotsMeta = reportDoc.querySelector('meta[name="robots"]')?.getAttribute('content') ?? ''
      expect(robotsMeta).toContain('noindex')
      expect(reportDoc.querySelector('header.site-header')).not.toBeNull()
      expect(reportDoc.querySelector('main.site-main article.block-legal')).not.toBeNull()
      expect(reportDoc.querySelector('footer.site-footer')).not.toBeNull()
      const siteStylesheet = reportDoc.querySelector(`link[rel="stylesheet"][href="/${artifact.hashedCssPath}"]`)
      expect(siteStylesheet).not.toBeNull()

      // 明确暂未提交、未受理，并列出当前可用步骤
      const mainEl = reportDoc.querySelector('main')
      expect(mainEl).not.toBeNull()
      const mainText = mainEl?.textContent ?? ''
      tc.assertNotSubmitted(mainText)

      const stepItems = [...(mainEl?.querySelectorAll('ol li') ?? [])]
      expect(stepItems.length, `${tc.originPath} report explanation must list actionable steps`).toBeGreaterThanOrEqual(2)

      // 说明页与页脚均保留可访问的同语种隐私链接
      const allPrivacyLinks = [...reportDoc.querySelectorAll('a')].filter((a) => (a.getAttribute('href') ?? '').split('#')[0] === tc.expectedPrivacyPath)
      expect(allPrivacyLinks.length).toBeGreaterThanOrEqual(1)
      const privacyRes = await fetchHtml(worker, tc.expectedPrivacyPath)
      expect(privacyRes.status).toBe(200)

      // 执行页面同源外链脚本：零网络外发、零本地存储写入，且取消/返回链接精确指向来源页
      const onNetworkAttempt = vi.fn()
      const onStorageWrite = vi.fn()
      await executeReportPageScripts({
        worker,
        doc: reportDoc,
        pageUrl: `${BASE_URL}${reportHref}`,
        referrer: `${BASE_URL}${tc.originPath}`,
        onNetworkAttempt,
        onStorageWrite,
      })
      expect(onNetworkAttempt).not.toHaveBeenCalled()
      expect(onStorageWrite).not.toHaveBeenCalled()

      const returnLink = reportDoc.querySelector('main a[data-report-return]')
      expect(returnLink, `${tc.originPath} report page must render cancel/return link`).not.toBeNull()
      const returnHref = returnLink?.getAttribute('href') ?? ''
      expect(returnHref, `${tc.originPath} cancel/return link must point back to origin page`).toBe(tc.originPath)

      const backRes = await fetchHtml(worker, returnHref)
      expect(backRes.status).toBe(200)
      expect(backRes.html).toBe(originRes.html)
    }
  })

  it('不采集任何信息、不含表单输入、不伪造已提交回执，且对跨站或异常 from 参数安全回退到本语种首页', async () => {
    const input = buildUnifiedCompileInput()
    const { worker } = await createPublishedStorefront(input)

    for (const [reportPath, expectedHome] of [
      ['/report-site', '/'],
      ['/zh-CN/report-site', '/zh-CN'],
    ] as const) {
      const res = await fetchHtml(worker, reportPath)
      expect(res.status).toBe(200)
      const doc = parseHtml(res.html)
      const main = doc.querySelector('main')
      expect(main).not.toBeNull()

      // 零信息采集控件
      expect([...(main?.querySelectorAll('form, input, textarea, select, button[type="submit"]') ?? [])]).toHaveLength(0)

      // 不伪造回执编号或成功受理文案
      const text = main?.textContent ?? ''
      expect(text).not.toMatch(/\b(?:RPT|INQ|CASE)-\d+/i)
      expect(text).not.toMatch(/report has been received|submitted successfully|举报已提交|已成功受理/i)

      // 恶意跨站、协议相对、内部 API 与自环路径一律拒绝并回退至本语种首页
      for (const unsafeFrom of ['https://evil.example/phish', '//evil.example/phish', 'javascript:alert(1)', '/_api/inquiry', reportPath]) {
        const freshDoc = parseHtml(res.html)
        const onNetworkAttempt = vi.fn()
        const onStorageWrite = vi.fn()
        await executeReportPageScripts({
          worker,
          doc: freshDoc,
          pageUrl: `${BASE_URL}${reportPath}?from=${encodeURIComponent(unsafeFrom)}`,
          referrer: 'https://external.example/page',
          onNetworkAttempt,
          onStorageWrite,
        })
        expect(onNetworkAttempt).not.toHaveBeenCalled()
        expect(onStorageWrite).not.toHaveBeenCalled()
        expect(freshDoc.querySelector('main a[data-report-return]')?.getAttribute('href')).toBe(expectedHome)
      }
    }
  })

  it('增量编译单页变更时，英简举报说明页与全量编译产物逐字节一致', () => {
    const renderer = createStaticSiteRenderer()
    const prevInput = buildUnifiedCompileInput()
    const prevArtifact = renderer.compileStaticSiteRelease(prevInput)

    const termsPage = prevInput.site.pages.find((p) => p.type === 'TERMS')
    if (!termsPage) throw new Error('missing TERMS page in fixture')

    const nextInput: CompileInput = {
      ...prevInput,
      site: {
        ...prevInput.site,
        pages: prevInput.site.pages.map((p) =>
          p.id === termsPage.id
            ? {
                ...p,
                document: JSON.parse(JSON.stringify(p.document).replace('quotations', 'formal quotations')),
              }
            : p,
        ),
      },
    }

    const inc = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)
    const full = renderer.compileStaticSiteRelease(nextInput)

    expect(inc.mode).toBe('INCREMENTAL')
    expect(full.files['report-site/index.html']).toBeDefined()
    expect(full.files['zh-CN/report-site/index.html']).toBeDefined()
    expect(inc.artifact.files['report-site/index.html']).toEqual(full.files['report-site/index.html'])
    expect(inc.artifact.files['zh-CN/report-site/index.html']).toEqual(full.files['zh-CN/report-site/index.html'])
  })
})
