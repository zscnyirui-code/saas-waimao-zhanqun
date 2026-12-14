// C1-HEADER-INQUIRY-TARGET（C1-06 / R-028）：
// 通过真实静态站点编译器与 Storefront Worker 端到端解析英中双语首页、联系页、隐私页与条款页的页头询盘按钮：
//   1) 本页含 InquiryForm（含嵌套容器及多表单去重锚点）时保留 href="#inquiry"，且本页存在唯一 id="inquiry" 与表单；
//   2) 本页无 InquiryForm 时按同语种 CONTACT 页实际路由输出 <localizedContactRoute>#inquiry，CONTACT 改路由后自动同步，绝不硬编码 /contact；
//   3) 目标页经 Worker 解析确为对应语种、含唯一 id="inquiry" 锚点与表单；无可达目标时不输出死链，禁用时不展示；全程不提交询盘。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

type SitePage = CompileInput['site']['pages'][number]
type LocalePageData = {
  root: { props: { title: string; description?: string; noindex?: boolean } }
  content: readonly { type: string; props: Record<string, unknown> }[]
}

const TENANT_ID = 'c1060000-0000-4000-8000-000000000028'

interface ParsedWorkerPage {
  readonly path: string
  readonly html: string
  readonly lang: string | null
  readonly headerHtml: string
  readonly headerButtonHrefs: readonly string[]
  readonly inquiryAnchorCount: number
  readonly hasInquiryFormInAnchor: boolean
}

function parseHeaderButtonHrefs(headerHtml: string): string[] {
  const matches = [...headerHtml.matchAll(/<a\b[^>]*\bclass="[^"]*\bbtn\b[^"]*"[^>]*>/gi)]
  return matches.map((m) => m[0].match(/\bhref="([^"]*)"/i)?.[1] ?? '').filter(Boolean)
}

function parseWorkerHtml(path: string, html: string): ParsedWorkerPage {
  const lang = html.match(/<html\b[^>]*\blang="([^"]+)"/i)?.[1] ?? null
  const headerHtml = html.match(/<header\b[^>]*\bclass="[^"]*\bsite-header\b[^"]*"[^>]*>[\s\S]*?<\/header>/i)?.[0] ?? ''
  const headerButtonHrefs = parseHeaderButtonHrefs(headerHtml)
  const inquiryAnchorMatches = [...html.matchAll(/\bid="inquiry"/gi)]
  const anchorSection = html.match(/<section\b[^>]*\bid="inquiry"[^>]*>[\s\S]*?<\/section>/i)?.[0] ?? ''
  const hasInquiryFormInAnchor = /<form\b[^>]*\bdata-inquiry-form="true"/i.test(anchorSection) && /\baction="\/_api\/inquiry"/i.test(anchorSection)
  return {
    path,
    html,
    lang,
    headerHtml,
    headerButtonHrefs,
    inquiryAnchorCount: inquiryAnchorMatches.length,
    hasInquiryFormInAnchor,
  }
}

describe('C1-HEADER-INQUIRY-TARGET — 买家站页头询盘按钮跨页同语种可达目标、改路由同步与零死链验收', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  function createHarness() {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected outbound fetch or inquiry submission')
    })
    vi.stubGlobal('fetch', externalFetch)

    const runtime = createPlatformBackendRuntime()
    const host = runtime.siteEngine.allocatePlatformSubdomain(TENANT_ID, 'header-inquiry-target')
    const baseUrl = `https://${host}`
    const renderer = createStaticSiteRenderer()
    const worker = createStorefrontWorker({ runtime })

    async function compileAndPublish(site: CompileInput['site'], releaseId: string) {
      const base = buildDemoCompileInput()
      const artifact = renderer.compileStaticSiteRelease({
        ...base,
        tenantId: TENANT_ID,
        releaseId,
        baseUrl,
        trustLevel: 'T1',
        site,
      })
      await runtime.siteEngine.publishStaticRelease({
        tenantId: TENANT_ID,
        releaseId,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: artifact.files,
      })
    }

    async function fetchPage(path: string): Promise<ParsedWorkerPage> {
      const req = new Request(`${baseUrl}${path}`, { method: 'GET' })
      expect(req.method).toBe('GET')
      expect(path).not.toContain('/_api/inquiry')
      const res = await worker.fetch(req)
      expect(res.status, `Expected 200 for ${path}`).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      return parseWorkerHtml(path, await res.text())
    }

    return { baseUrl, externalFetch, compileAndPublish, fetchPage }
  }

  it('1. 英中双语首页、联系页、隐私页与条款页：有表单页保留 #inquiry 且锚点唯一；无表单页指向同语种联系页 #inquiry 并经 Worker 核实目标表单', async () => {
    const h = createHarness()
    const demo = buildDemoCompileInput().site

    // 在首页额外包裹一层 Section 容器并放置第二个 InquiryForm，验证嵌套识别与单页唯一 id="inquiry" 锚点
    const pagesWithNestedAndSecondForm: SitePage[] = demo.pages.map((page) => {
      if (page.type !== 'HOME') return page
      const doc = page.document as { schemaVersion: number; locales: Record<'en' | 'zh-CN', LocalePageData> }
      const wrapLocale = (locData: LocalePageData, secondTitle: string): LocalePageData => ({
        ...locData,
        content: [
          {
            type: 'Section',
            props: {
              id: 'nested-home-wrap',
              _v: 1,
              background: 'default',
              width: 'container',
              padding: 'normal',
              children: locData.content,
            },
          },
          {
            type: 'InquiryForm',
            props: {
              id: 'secondary-home-inquiry',
              _v: 1,
              title: secondTitle,
              extraFields: [],
              submitLabel: 'Send',
              successMessage: 'Received.',
              consentText: 'Consent to reply.',
            },
          },
        ],
      })
      return {
        ...page,
        document: {
          ...doc,
          locales: {
            en: wrapLocale(doc.locales.en, 'Quick Footer Inquiry'),
            'zh-CN': wrapLocale(doc.locales['zh-CN'], '页底快速询盘'),
          },
        },
      }
    })

    await h.compileAndPublish({ ...demo, pages: pagesWithNestedAndSecondForm }, 'rel-header-target-1')

    // 1) 有表单页（英中首页、英中联系页）：页头按钮保留 #inquiry，且本页含唯一 id="inquiry" 锚点与表单
    for (const [path, expectedLang] of [
      ['/', 'en'],
      ['/zh-CN', 'zh-CN'],
      ['/contact', 'en'],
      ['/zh-CN/contact', 'zh-CN'],
    ] as const) {
      const page = await h.fetchPage(path)
      expect(page.lang, path).toBe(expectedLang)
      expect(page.headerButtonHrefs, path).toEqual(['#inquiry'])
      expect(page.inquiryAnchorCount, `Expected unique #inquiry anchor on ${path}`).toBe(1)
      expect(page.hasInquiryFormInAnchor, path).toBe(true)
    }

    // 2) 无表单页（英中隐私页、英中条款页）：页头按钮指向同语种 CONTACT 路由 + #inquiry，经 Worker 跟进核实目标语言、唯一锚点与表单
    for (const [path, expectedLang, expectedTargetHref, expectedTargetPath] of [
      ['/privacy', 'en', '/contact#inquiry', '/contact'],
      ['/terms', 'en', '/contact#inquiry', '/contact'],
      ['/zh-CN/privacy', 'zh-CN', '/zh-CN/contact#inquiry', '/zh-CN/contact'],
      ['/zh-CN/terms', 'zh-CN', '/zh-CN/contact#inquiry', '/zh-CN/contact'],
    ] as const) {
      const sourcePage = await h.fetchPage(path)
      expect(sourcePage.lang, path).toBe(expectedLang)
      expect(sourcePage.inquiryAnchorCount, path).toBe(0)
      expect(sourcePage.headerButtonHrefs, path).toEqual([expectedTargetHref])

      const [targetPath, fragment] = expectedTargetHref.split('#')
      expect(targetPath).toBe(expectedTargetPath)
      expect(fragment).toBe('inquiry')

      const targetPage = await h.fetchPage(targetPath ?? '')
      expect(targetPage.lang).toBe(expectedLang)
      expect(targetPage.inquiryAnchorCount).toBe(1)
      expect(targetPage.hasInquiryFormInAnchor).toBe(true)
    }

    expect(h.externalFetch).not.toHaveBeenCalled()
  })

  it('2. CONTACT 页改路由后自动同步（绝不硬写 /contact）：英中隐私页与条款页全部指向新联系页路由并经 Worker 可达', async () => {
    const h = createHarness()
    const demo = buildDemoCompileInput().site
    const renamedSite: CompileInput['site'] = {
      ...demo,
      pages: demo.pages.map((page) => (page.type === 'CONTACT' ? { ...page, route: '/project-desk' } : page)),
    }

    await h.compileAndPublish(renamedSite, 'rel-header-target-renamed')

    for (const [path, expectedLang, expectedHref, expectedTargetPath] of [
      ['/', 'en', '#inquiry', '/'],
      ['/zh-CN', 'zh-CN', '#inquiry', '/zh-CN'],
      ['/project-desk', 'en', '#inquiry', '/project-desk'],
      ['/zh-CN/project-desk', 'zh-CN', '#inquiry', '/zh-CN/project-desk'],
      ['/privacy', 'en', '/project-desk#inquiry', '/project-desk'],
      ['/terms', 'en', '/project-desk#inquiry', '/project-desk'],
      ['/zh-CN/privacy', 'zh-CN', '/zh-CN/project-desk#inquiry', '/zh-CN/project-desk'],
      ['/zh-CN/terms', 'zh-CN', '/zh-CN/project-desk#inquiry', '/zh-CN/project-desk'],
    ] as const) {
      const page = await h.fetchPage(path)
      expect(page.lang, path).toBe(expectedLang)
      expect(page.headerButtonHrefs, path).toEqual([expectedHref])
      expect(page.headerHtml, path).not.toContain('"/contact')
      expect(page.headerHtml, path).not.toContain('"/zh-CN/contact')

      const target = expectedHref === '#inquiry' ? page : await h.fetchPage(expectedTargetPath)
      expect(target.lang).toBe(expectedLang)
      expect(target.inquiryAnchorCount).toBe(1)
      expect(target.hasInquiryFormInAnchor).toBe(true)
    }
  })

  it('3. 无可达表单目标时不输出死链；页头询盘按钮禁用时全站均不展示', async () => {
    const h = createHarness()
    const demo = buildDemoCompileInput().site

    // 场景 A：CONTACT 页仅放纯文本（无 InquiryForm），首页保留 InquiryForm 以满足整站至少一个询盘入口
    const noFormContactDoc = {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'Office Directory' } },
          content: [
            {
              type: 'RichText',
              props: { id: 'contact-text', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'Call office.' }] }] } },
            },
          ],
        } satisfies LocalePageData,
        'zh-CN': {
          root: { props: { title: '办事处名录' } },
          content: [
            {
              type: 'RichText',
              props: { id: 'contact-text', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: '电话联系。' }] }] } },
            },
          ],
        } satisfies LocalePageData,
      },
    }
    const unreachableContactFormSite: CompileInput['site'] = {
      ...demo,
      pages: demo.pages.map((page) => (page.type === 'CONTACT' ? { ...page, document: noFormContactDoc } : page)),
    }
    await h.compileAndPublish(unreachableContactFormSite, 'rel-header-no-contact-form')

    // 首页自身有 InquiryForm，仍保留 #inquiry；无表单的联系页、隐私页、条款页因无可达目标均不输出死链按钮
    for (const path of ['/', '/zh-CN'] as const) {
      const homePage = await h.fetchPage(path)
      expect(homePage.headerButtonHrefs, path).toEqual(['#inquiry'])
      expect(homePage.inquiryAnchorCount, path).toBe(1)
    }
    for (const path of ['/contact', '/zh-CN/contact', '/privacy', '/zh-CN/privacy', '/terms', '/zh-CN/terms'] as const) {
      const formFreePage = await h.fetchPage(path)
      expect(formFreePage.inquiryAnchorCount, path).toBe(0)
      expect(formFreePage.headerButtonHrefs, `Must not emit dead inquiry link on ${path}`).toEqual([])
    }

    // 场景 B：页头询盘按钮显式禁用（enabled: false）时，全站英中首页、联系页、隐私页、条款页均不渲染该按钮
    const disabledButtonSite: CompileInput['site'] = {
      ...demo,
      settings: {
        ...demo.settings,
        header: {
          ...demo.settings.header,
          inquiryButton: { ...demo.settings.header.inquiryButton, enabled: false },
        },
      },
    }
    await h.compileAndPublish(disabledButtonSite, 'rel-header-disabled')

    for (const path of ['/', '/zh-CN', '/contact', '/zh-CN/contact', '/privacy', '/zh-CN/privacy', '/terms', '/zh-CN/terms'] as const) {
      const page = await h.fetchPage(path)
      expect(page.headerButtonHrefs, `Header inquiry button must be hidden when disabled on ${path}`).toEqual([])
    }

    expect(h.externalFetch).not.toHaveBeenCalled()
  })
})
