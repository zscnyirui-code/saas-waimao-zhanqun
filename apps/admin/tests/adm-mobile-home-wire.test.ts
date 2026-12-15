// @vitest-environment happy-dom
// ADM-MOBILE-HOME-WIRE（UI-MB-01，P0）独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. 4 个真实商户接口解析器（/api/merchant/inquiries|quotes|facts 与 /api/releases），区分真实 0 与非法载荷 null；
// 2. 首屏零自动请求兼容既有锁测，显式加载时展示骨架屏（motion-reduce:animate-none）；
// 3. 单卡 500 故障隔离：仅失败卡显示 “—” 与单卡重试（绝不显示成 0），重试仅重发该卡接口，其他卡片正常显示真实计数与 0 值；
// 4. 网站卡展示线上版本/时间并链接 /site/releases，营销卡诚实展示未连接引导链接 /marketing/accounts；全交互 >=44px（min-h-11），中英双语零泄漏。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../src')
const mobileDir = join(srcDir, 'components/mobile')

interface SiteReleaseSummary {
  liveVersion: number | null
  lastPublishedAt: string | null
  draftPageCount: number
  blockingCount: number
}

interface MobileHomeWorklistModule {
  parseInquiriesCount: (payload: unknown) => number | null
  parseQuotesCount: (payload: unknown) => number | null
  parseFactsCount: (payload: unknown) => number | null
  parseReleasesStatus: (payload: unknown) => SiteReleaseSummary | null
  MobileHomeWorklist: ComponentType<{ locale: string; autoLoad?: boolean }>
}

async function loadWorklistModule(): Promise<MobileHomeWorklistModule> {
  return (await import(/* @vite-ignore */ join(mobileDir, 'mobile-home-worklist.tsx'))) as MobileHomeWorklistModule
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-MOBILE-HOME-WIRE · 文件结构、Tokens v2 与双语字典卫生', () => {
  it('工作台组件与双语字典存在、键集对称、无硬编码 hex 色值、无内部代号与原型字样，且 page.tsx 已挂载', () => {
    for (const rel of ['mobile-home-worklist.tsx', 'mobile-home-worklist-messages.zh-CN.json', 'mobile-home-worklist-messages.en.json']) {
      expect(existsSync(join(mobileDir, rel)), `缺少 ${rel}`).toBe(true)
    }

    const compSrc = readFileSync(join(mobileDir, 'mobile-home-worklist.tsx'), 'utf8')
    expect(compSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const pageSrc = readFileSync(join(srcDir, 'app/page.tsx'), 'utf8')
    expect(pageSrc).toContain('MobileHomeWorklist')
    expect(pageSrc).toContain("t('home.countPending')")

    const zh = JSON.parse(readFileSync(join(mobileDir, 'mobile-home-worklist-messages.zh-CN.json'), 'utf8')) as Record<string, string>
    const en = JSON.parse(readFileSync(join(mobileDir, 'mobile-home-worklist-messages.en.json'), 'utf8')) as Record<string, string>
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k}`).not.toMatch(/M01|M04|M05|原型|模拟|prototype/i)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k}`).not.toMatch(/M01|M04|M05|prototype/i)
    }
  })

  it('响应解析器准确区分真实 0 与非法载荷 null', async () => {
    const { parseInquiriesCount, parseQuotesCount, parseFactsCount, parseReleasesStatus } = await loadWorklistModule()

    expect(parseInquiriesCount({ items: [{ status: 'NEW' }, { status: 'OPEN' }, { status: 'REPLIED' }] })).toBe(2)
    expect(parseInquiriesCount({ items: [] })).toBe(0)
    expect(parseInquiriesCount({ invalid: true })).toBeNull()

    expect(parseQuotesCount({ quotes: [{ status: 'DRAFT' }, { status: 'SENT' }, { status: 'PENDING_APPROVAL' }] })).toBe(2)
    expect(parseQuotesCount({ quotes: [] })).toBe(0)
    expect(parseQuotesCount(null)).toBeNull()

    expect(parseFactsCount({ counts: { pending: 3, confirmed: 5, expired: 0, rejected: 0 }, items: [] })).toBe(3)
    expect(parseFactsCount({ counts: { pending: 0, confirmed: 2, expired: 0, rejected: 0 }, items: [] })).toBe(0)
    expect(parseFactsCount({ bad: 1 })).toBeNull()

    expect(
      parseReleasesStatus({
        site: { id: 's-1', currentReleaseId: 'r-4', draftPageCount: 2 },
        releases: [
          { id: 'r-4', version: 4, status: 'LIVE', blockingCount: 0, publishedAt: '2026-12-10T08:00:00.000Z' },
          { id: 'r-3', version: 3, status: 'ARCHIVED', blockingCount: 1, publishedAt: '2026-12-01T08:00:00.000Z' },
        ],
      }),
    ).toEqual({
      liveVersion: 4,
      lastPublishedAt: '2026-12-10T08:00:00.000Z',
      draftPageCount: 2,
      blockingCount: 0,
    })
    expect(parseReleasesStatus({ site: null, releases: [] })).toEqual({
      liveVersion: null,
      lastPublishedAt: null,
      draftPageCount: 0,
      blockingCount: 0,
    })
    expect(parseReleasesStatus('not-an-object')).toBeNull()
  })
})

describe('ADM-MOBILE-HOME-WIRE · 实时待办单卡故障隔离、骨架屏与触控高度', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it.each(['zh-CN', 'en'] as const)('MobileHomeWorklist (%s)：首屏不发请求、单卡 500 仅该卡报 — 与单卡重试、区分真 0、全控件 >=44px', async (locale) => {
    const { MobileHomeWorklist } = await loadWorklistModule()

    await act(async () => {
      root.render(h(StrictMode, null, h(MobileHomeWorklist, { locale })))
    })

    // 1) 默认不发自动请求，全量交互元素均为 min-h-11 (>=44px)
    expect(fetchMock).not.toHaveBeenCalled()
    for (const control of host.querySelectorAll<HTMLElement>('button, a')) {
      expect(control.className, control.textContent ?? '').toContain('min-h-11')
    }
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    // M05 营销卡诚实引导至 /marketing/accounts，不伪造 0 条帖子
    const marketingCard = host.querySelector<HTMLElement>('[data-worklist-card="marketing"]')
    expect(marketingCard?.querySelector('a[href="/marketing/accounts"]')).not.toBeNull()
    expect(marketingCard?.querySelector('[data-metric-value]')?.textContent?.trim()).toBe('—')

    // 2) 点击加载：quotes 返回 500，inquiries=2，facts=0，releases=v4
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      if (url.includes('/api/merchant/inquiries')) {
        return Response.json({ items: [{ status: 'NEW' }, { status: 'OPEN' }, { status: 'REPLIED' }] })
      }
      if (url.includes('/api/merchant/quotes')) {
        return Response.json({ code: 'internal' }, { status: 500 })
      }
      if (url.includes('/api/merchant/facts')) {
        return Response.json({ counts: { pending: 0, confirmed: 6, expired: 0, rejected: 0 }, items: [] })
      }
      if (url.includes('/api/releases')) {
        return Response.json({
          site: { id: 'site-1', currentReleaseId: 'rel-4', draftPageCount: 3 },
          releases: [{ id: 'rel-4', version: 4, status: 'LIVE', blockingCount: 0, publishedAt: '2026-12-12T08:00:00.000Z' }],
        })
      }
      return Response.json({}, { status: 404 })
    })

    const loadBtn = host.querySelector<HTMLButtonElement>('button[data-action="load-worklist"]')
    expect(loadBtn).not.toBeNull()
    if (!loadBtn) return
    await act(async () => loadBtn.click())
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(4)

    // inquiries = 2
    const inquiriesCard = host.querySelector<HTMLElement>('[data-worklist-card="inquiries"]')
    expect(inquiriesCard?.querySelector('[data-metric-value]')?.textContent?.trim()).toBe('2')
    expect(inquiriesCard?.querySelector('[role="alert"]')).toBeNull()

    // facts = 0（真实零值，区别于未读/失败的 —）
    const factsCard = host.querySelector<HTMLElement>('[data-worklist-card="facts"]')
    expect(factsCard?.querySelector('[data-metric-value]')?.textContent?.trim()).toBe('0')
    expect(factsCard?.querySelector('[role="alert"]')).toBeNull()

    // releases = v4 + 入口 /site/releases
    const siteCard = host.querySelector<HTMLElement>('[data-worklist-card="site"]')
    expect(siteCard?.querySelector('[data-metric-value]')?.textContent?.trim()).toBe('v4')
    expect(siteCard?.querySelector('a[href="/site/releases"]')).not.toBeNull()
    expect(siteCard?.querySelector('[role="alert"]')).toBeNull()

    // quotes 失败：必须显示 —（严禁显示成 0）、有 role="alert" 与单卡重试按钮
    const quotesCard = host.querySelector<HTMLElement>('[data-worklist-card="quotes"]')
    expect(quotesCard?.querySelector('[data-metric-value]')?.textContent?.trim()).toBe('—')
    expect(quotesCard?.querySelector('[role="alert"]')).not.toBeNull()
    const retryBtn = quotesCard?.querySelector<HTMLButtonElement>('button[data-retry-card="quotes"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    // 3) 单卡重试仅重发 /api/merchant/quotes，成功后显示真实计数 1
    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce(Response.json({ quotes: [{ status: 'DRAFT' }, { status: 'SENT' }] }))

    if (retryBtn) {
      await act(async () => retryBtn.click())
      await flushMicrotasks()
    }

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/merchant/quotes')
    expect(quotesCard?.querySelector('[data-metric-value]')?.textContent?.trim()).toBe('1')
    expect(quotesCard?.querySelector('[role="alert"]')).toBeNull()
  })

  it('请求进行中展示无障碍骨架屏（aria-busy="true" 与 motion-reduce:animate-none）', async () => {
    const { MobileHomeWorklist } = await loadWorklistModule()
    const pendingControl: { resolve: (() => void) | null } = { resolve: null }
    const pendingPromise = new Promise<Response>((resolve) => {
      pendingControl.resolve = () => resolve(Response.json({ items: [] }))
    })
    fetchMock.mockReturnValue(pendingPromise)

    await act(async () => {
      root.render(h(StrictMode, null, h(MobileHomeWorklist, { locale: 'zh-CN' })))
    })

    const loadBtn = host.querySelector<HTMLButtonElement>('button[data-action="load-worklist"]')
    expect(loadBtn).not.toBeNull()
    if (!loadBtn) return

    await act(async () => loadBtn.click())
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    pendingControl.resolve?.()
    await flushMicrotasks()
  })
})
