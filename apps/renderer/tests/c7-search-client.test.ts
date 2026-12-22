// C7-SEARCH-CLIENT 独立验收测试（Dot3 · C7-10 R2）：
// 1. 编译包含已配置 search-results 页、多个已索引商品页与未索引页的静态站点；
// 2. 在浏览器端模拟读取同版 search-index.<locale>.json，验证输入已确认型号可看到并打开正确详情；
// 3. 切换另一个型号、无匹配及清空查询均不残留旧结果，未索引页不出现；
// 4. 搜索仅访问同源静态索引文件，不增加服务端查询参数或第三方请求。

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import type { PageData, SitePageInput } from '@platform/sitespec'
import { describe, expect, it, vi } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

interface DomEl {
  value: string
  textContent: string | null
  children: { length: number }
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelectorAll(sel: string): Iterable<DomEl>
}

interface DomWin {
  document: {
    documentElement: { innerHTML: string; lang: string }
    body: { innerHTML: string }
    createElement(tag: string): unknown
    querySelector(sel: string): DomEl | null
    querySelectorAll(sel: string): Iterable<DomEl>
  }
  location: unknown
  history: { replaceState(data: unknown, unused: string, url?: string | null): void }
  Event: new (type: string, init?: Record<string, unknown>) => unknown
}

const happyDomRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = happyDomRequire('happy-dom') as {
  Window: new (opts?: Record<string, unknown>) => DomWin
}

function createSearchWin(pathUrl = '/search'): DomWin {
  return new Window({
    url: `https://demo.sites.neutral-host.test${pathUrl}`,
    settings: {
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      enableJavaScriptEvaluation: false,
      handleDisabledFileLoadingAsSuccess: true,
    },
  })
}

function compileSearchSite() {
  const input = buildDemoCompileInput()
  const searchBody = (title: string): PageData => ({
    root: { props: { title } },
    content: [
      {
        type: 'UtilityMessage',
        props: { id: 'search-box', _v: 1, kind: 'search-results', title, actions: [] },
      },
    ],
  })
  const searchPage: SitePageInput = {
    id: '00000000-0000-4000-8000-000000000951',
    type: 'CUSTOM',
    route: '/search',
    document: {
      schemaVersion: 1,
      locales: {
        en: searchBody('Search products'),
        'zh-CN': searchBody('搜索产品'),
      },
    },
  }
  const prodHb15: SitePageInput = {
    id: '00000000-0000-4000-8000-000000000952',
    type: 'CUSTOM',
    route: '/products/hb-15',
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'HB-15 High Bay Light' } },
          content: [{ type: 'Hero', props: { id: 'h1', _v: 1, headline: 'HB-15 High Bay Light 150W', media: { kind: 'none' }, align: 'start' } }],
        },
        'zh-CN': {
          root: { props: { title: 'HB-15 工矿灯' } },
          content: [{ type: 'Hero', props: { id: 'h1', _v: 1, headline: 'HB-15 高天棚工矿灯 150W', media: { kind: 'none' }, align: 'start' } }],
        },
      },
    },
  }
  const prodDl12: SitePageInput = {
    id: '00000000-0000-4000-8000-000000000953',
    type: 'CUSTOM',
    route: '/products/dl-12',
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'DL-12 Downlight' } },
          content: [{ type: 'Hero', props: { id: 'h2', _v: 1, headline: 'DL-12 Recessed Downlight 12W', media: { kind: 'none' }, align: 'start' } }],
        },
        'zh-CN': {
          root: { props: { title: 'DL-12 筒灯' } },
          content: [{ type: 'Hero', props: { id: 'h2', _v: 1, headline: 'DL-12 嵌入式筒灯 12W', media: { kind: 'none' }, align: 'start' } }],
        },
      },
    },
  }
  const hiddenDraft: SitePageInput = {
    id: '00000000-0000-4000-8000-000000000954',
    type: 'CUSTOM',
    route: '/internal/secret-xx99',
    document: {
      schemaVersion: 1,
      locales: {
        en: {
          root: { props: { title: 'SECRET-XX99 Hidden Draft', noindex: true } },
          content: [{ type: 'Hero', props: { id: 'h3', _v: 1, headline: 'SECRET-XX99 Internal Draft', media: { kind: 'none' }, align: 'start' } }],
        },
        'zh-CN': {
          root: { props: { title: 'SECRET-XX99 内部草稿', noindex: true } },
          content: [{ type: 'Hero', props: { id: 'h3', _v: 1, headline: 'SECRET-XX99 未索引草稿', media: { kind: 'none' }, align: 'start' } }],
        },
      },
    },
  }

  return createStaticSiteRenderer().compileStaticSiteRelease({
    ...input,
    site: {
      settings: {
        ...input.site.settings,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
      },
      pages: [...input.site.pages, searchPage, prodHb15, prodDl12, hiddenDraft],
    },
  })
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25))
}

describe('C7-SEARCH-CLIENT: 浏览器内按当前语言查询同版静态索引', () => {
  it('输入已确认型号可见并打开详情；切换型号、无匹配与清空无残留，未索引页不出现，仅读同源静态索引', async () => {
    const win = createSearchWin('/search')
    const doc = win.document
    const artifact = compileSearchSite()
    const searchHtml = artifact.files['search/index.html']?.content ?? ''
    expect(searchHtml).toContain('data-search-index="/search-index.en.json"')

    const fetchedUrls: string[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      const key = url.replace(/^\//, '')
      const file = artifact.files[key]
      if (!file) return new Response('Not found', { status: 404 })
      return new Response(file.content, { status: 200, headers: { 'Content-Type': file.contentType } })
    })

    doc.documentElement.innerHTML = searchHtml
      .replace(/^<!doctype html>/i, '')
      .replace(/^<html[^>]*>/i, '')
      .replace(/<\/html>\s*$/i, '')
    doc.documentElement.lang = 'en'

    expect(artifact.hashedInteractiveJsPath).toBeTruthy()
    const coreJs = artifact.files[artifact.hashedInteractiveJsPath as string]?.content ?? ''
    runInNewContext(coreJs, {
      window: win,
      document: doc,
      location: win.location,
      history: win.history,
      fetch: fetchMock,
      URLSearchParams,
      setTimeout: () => 0,
      clearTimeout: () => {},
    })

    const input = doc.querySelector('form[role="search"] input[name="q"]')
    const form = doc.querySelector('form[role="search"]')
    const results = doc.querySelector('[data-search-results]')
    expect(input).not.toBeNull()
    expect(form).not.toBeNull()
    expect(results).not.toBeNull()

    if (input) {
      input.value = 'HB-15'
      form?.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
    }
    await flushMicrotasks()

    let links = [...(results?.querySelectorAll('a') ?? [])]
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('/products/hb-15')
    expect(links[0]?.textContent).toContain('HB-15')

    if (input) {
      input.value = 'DL-12'
      input.dispatchEvent(new win.Event('input', { bubbles: true }))
    }
    await flushMicrotasks()

    links = [...(results?.querySelectorAll('a') ?? [])]
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('/products/dl-12')
    expect(results?.textContent).not.toContain('HB-15')

    if (input) {
      input.value = 'SECRET-XX99'
      input.dispatchEvent(new win.Event('input', { bubbles: true }))
    }
    await flushMicrotasks()
    expect([...(results?.querySelectorAll('a') ?? [])]).toHaveLength(0)

    if (input) {
      input.value = 'NO-SUCH-MODEL-999'
      input.dispatchEvent(new win.Event('input', { bubbles: true }))
    }
    await flushMicrotasks()
    expect([...(results?.querySelectorAll('a') ?? [])]).toHaveLength(0)

    if (input) {
      input.value = ''
      input.dispatchEvent(new win.Event('input', { bubbles: true }))
    }
    await flushMicrotasks()
    expect(results?.children.length).toBe(0)

    expect(fetchedUrls).toEqual(['/search-index.en.json'])
  })

  it('zh-CN 搜索页按当前语言读取 search-index.zh-CN.json', async () => {
    const win = createSearchWin('/zh-CN/search?q=HB-15')
    const doc = win.document
    const artifact = compileSearchSite()
    const zhHtml = artifact.files['zh-CN/search/index.html']?.content ?? ''
    expect(zhHtml).toContain('data-search-index="/search-index.zh-CN.json"')

    const fetchedUrls: string[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchedUrls.push(url)
      const key = url.replace(/^\//, '')
      const file = artifact.files[key]
      if (!file) return new Response('Not found', { status: 404 })
      return new Response(file.content, { status: 200, headers: { 'Content-Type': file.contentType } })
    })

    doc.documentElement.innerHTML = zhHtml
      .replace(/^<!doctype html>/i, '')
      .replace(/^<html[^>]*>/i, '')
      .replace(/<\/html>\s*$/i, '')
    doc.documentElement.lang = 'zh-CN'

    const coreJs = artifact.files[artifact.hashedInteractiveJsPath as string]?.content ?? ''
    runInNewContext(coreJs, {
      window: win,
      document: doc,
      location: win.location,
      history: win.history,
      fetch: fetchMock,
      URLSearchParams,
      setTimeout: () => 0,
      clearTimeout: () => {},
    })
    await flushMicrotasks()

    const links = [...doc.querySelectorAll('[data-search-results] a')]
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('/zh-CN/products/hb-15')
    expect(fetchedUrls).toEqual(['/search-index.zh-CN.json'])
  })
})
