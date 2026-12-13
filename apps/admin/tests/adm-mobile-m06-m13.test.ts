// @vitest-environment happy-dom
// ADM-MOBILE-M06-M13 独立验收测试（Figma 2:3 · M06 12:421 / M10 2292:9945 / M11 2292:10119 / M12 2292:10293 / M13 2292:10461 / M02 三态 2292:10661-10816）。
// 验证：M06 三张分组卡片（身份/经营/账户）、M10–M13 与 M02 筛选切换及加载/空/出错三态、重试交互、双语成对文案与无造假数据。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileAnalyticsView, MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'

const here = dirname(fileURLToPath(import.meta.url))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
}

function get<T extends HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

describe('ADM-MOBILE-M06-M13 · M06 更多分组卡片（12:421）', () => {
  it('渲染身份卡、经营卡与账户卡三组卡片，覆盖 M10–M13 跳转入口与危险色退出登录', async () => {
    const onSignOut = vi.fn()
    await mount(h(MoreGroupedCards, { locale: 'zh-CN', current: '/more', signOutAction: onSignOut }))

    expect(get('[data-m06-card="identity"]')).toBeTruthy()
    const business = get('[data-m06-card="business"]')
    const account = get('[data-m06-card="account"]')

    expect(business.textContent).toContain('经营')
    for (const href of ['/', '/customers', '/quotes', '/mobile/products', '/facts', '/assets', '/mobile/analytics']) {
      expect(business.querySelector(`a[href="${href}"]`), `经营卡应包含 ${href}`).toBeTruthy()
    }

    expect(account.textContent).toContain('账户')
    for (const href of ['/wallet', '/settings']) {
      expect(account.querySelector(`a[href="${href}"]`), `账户卡应包含 ${href}`).toBeTruthy()
    }

    const signOutBtn = get<HTMLButtonElement>('[data-m06-card="account"] button[type="submit"]')
    expect(signOutBtn.className).toContain('text-danger')
    expect(signOutBtn.textContent).toContain('退出登录')
  })

  it('英文模式渲染完整英文分组标题与入口，不残留中文', async () => {
    await mount(h(MoreGroupedCards, { locale: 'en', current: '/more', signOutAction: vi.fn() }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(get('[data-m06-card="business"]').textContent).toContain('Operations')
    expect(get('[data-m06-card="account"]').textContent).toContain('Account')
  })
})

describe('ADM-MOBILE-M06-M13 · M02/M10/M11/M12/M13 筛选切换与三态', () => {
  it('M02 询盘支持加载骨架（progress + aria-busy）、引导空态与带重试按钮的出错态', async () => {
    await mount(h(MobileCollectionView, { kind: 'inquiries', locale: 'zh-CN', initialState: 'loading' }))
    const loadingRegion = get('[data-view-state="loading"]')
    expect(loadingRegion.getAttribute('aria-busy')).toBe('true')
    expect(loadingRegion.querySelector('progress')).toBeTruthy()
    expect(loadingRegion.querySelectorAll('[data-skeleton-card]').length).toBeGreaterThanOrEqual(3)

    await mount(h(MobileCollectionView, { kind: 'inquiries', locale: 'zh-CN', initialState: 'empty' }))
    const emptyRegion = get('[data-view-state="empty"]')
    expect(emptyRegion.textContent).toContain('还没有询盘')

    await mount(h(MobileCollectionView, { kind: 'inquiries', locale: 'zh-CN', initialState: 'error' }))
    const errorRegion = get('[data-view-state="error"]')
    expect(errorRegion.querySelector('[role="alert"]')).toBeTruthy()
    const retryBtn = get<HTMLButtonElement>('button[data-action="retry"]')
    expect(retryBtn.textContent).toContain('重新加载')
    expect(retryBtn.className).toContain('ui-interactive')
    expect(retryBtn.className).toContain('ui-press-outline')

    await act(async () => retryBtn.click())
    expect(get('[data-view-state="empty"]')).toBeTruthy()
  })

  it('M10 客户、M11 产品、M12 素材的标签栏遵循 ARIA tablist 语义且切换后更新 aria-selected', async () => {
    for (const kind of ['customers', 'products', 'assets'] as const) {
      await mount(h(MobileCollectionView, { kind, locale: 'zh-CN', initialState: 'empty' }))
      const tablist = get('[role="tablist"]')
      const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      expect(tabs.length, `${kind} 应有 4 个筛选标签`).toBe(4)
      expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
      expect(tabs[1]?.getAttribute('aria-selected')).toBe('false')

      await act(async () => tabs[1]?.click())
      expect(tabs[0]?.getAttribute('aria-selected')).toBe('false')
      expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    }
  })

  it('M13 数据页支持按日/按周/按月分段切换与三态展示，不放写死假业务指标', async () => {
    await mount(h(MobileAnalyticsView, { locale: 'zh-CN', initialState: 'empty' }))
    const group = get('[role="group"]')
    const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button[type="button"]'))
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['按日', '按周', '按月'])
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')

    await act(async () => buttons[2]?.click())
    expect(buttons[2]?.getAttribute('aria-pressed')).toBe('true')
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('false')
    expect(get('[data-view-state="empty"]')).toBeTruthy()
    // 禁止伪造 Figma 占位数字（1,284 / 38 / 2.4 小时 / 21%）作为真实业务数据
    expect(container.textContent).not.toContain('1,284')

    await mount(h(MobileAnalyticsView, { locale: 'zh-CN', initialState: 'error' }))
    expect(get('[data-view-state="error"] [role="alert"]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('button[data-action="retry"]').click())
    expect(get('[data-view-state="empty"]')).toBeTruthy()
  })
})

describe('ADM-MOBILE-M06-M13 · 路由文件与双语文案完备性', () => {
  it('M06、M02 与 M10–M13 独立路由文件均已创建且不触碰 dot4 在途目录', () => {
    const appDir = join(here, '../src/app')
    for (const rel of [
      'more/page.tsx',
      'inquiries/page.tsx',
      'customers/page.tsx',
      'assets/page.tsx',
      'mobile/products/page.tsx',
      'mobile/analytics/page.tsx',
    ]) {
      expect(existsSync(join(appDir, rel)), `缺少路由 ${rel}`).toBe(true)
    }
  })

  it('手机后台文案 zh-CN 与 en 键集合完全一致且无英文中文混杂', () => {
    const dir = join(here, '../src/components/mobile/messages')
    const zh = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
