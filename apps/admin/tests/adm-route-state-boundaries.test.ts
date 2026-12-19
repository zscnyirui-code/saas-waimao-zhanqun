// @vitest-environment happy-dom
// ADM-ROUTE-STATE-BOUNDARIES 独立验收测试（J2-03 TDD 先行 · UI-DK-00）：
// 1. 6 个核心路由目录（site/pages、marketing、wallet、settings、live-chat、automation）均具备合法的 loading.tsx 与 'use client' error.tsx；
// 2. RouteSkeleton 具备 aria-busy="true"、motion-reduce:animate-none、Tokens v2 零硬编码色值且不渲染重复 <main> 地标；
// 3. RouteError 具备 role="alert"、可聚焦 >=44px（min-h-11）重试按钮调用 reset()、返回首页入口（/）、绝不向 DOM 泄露堆栈/原始 error.message/敏感凭据；
// 4. 中英双语消息文件键集对称、英文零中文残留、零内部研发代号与原型调试字样。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')

const TARGET_ROUTES = ['site/pages', 'marketing', 'wallet', 'settings', 'live-chat', 'automation'] as const

type Locale = 'zh-CN' | 'en'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

async function loadModule<T>(relFromSrc: string): Promise<T> {
  const abs = resolve(ADMIN_SRC, relFromSrc)
  return (await import(/* @vite-ignore */ abs)) as T
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

describe('ADM-ROUTE-STATE-BOUNDARIES · 6 路由加载/出错边界与通用 RouteState 原语', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: Locale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(NextIntlClientProvider, providerProps)))
  }

  it('6 个路由目录均存在 loading.tsx 与声明 use client 的 error.tsx，且零硬编码色值', () => {
    const routeStatePath = resolve(ADMIN_SRC, 'components/ui/route-state.tsx')
    expect(existsSync(routeStatePath), '缺少 apps/admin/src/components/ui/route-state.tsx').toBe(true)
    const routeStateSrc = readFileSync(routeStatePath, 'utf8')
    expect(routeStateSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(routeStateSrc).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(routeStateSrc).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)

    for (const route of TARGET_ROUTES) {
      const loadingFile = resolve(ADMIN_SRC, `app/${route}/loading.tsx`)
      const errorFile = resolve(ADMIN_SRC, `app/${route}/error.tsx`)
      expect(existsSync(loadingFile), `缺少 ${route}/loading.tsx`).toBe(true)
      expect(existsSync(errorFile), `缺少 ${route}/error.tsx`).toBe(true)

      const errorSrc = readFileSync(errorFile, 'utf8').trimStart()
      expect(errorSrc, `${route}/error.tsx 必须以 'use client' 开头`).toMatch(/^['"]use client['"]/)
    }
  })

  it('双语文案文件 route-state-messages.{zh-CN,en}.json 键集一致、英文零中文、零内部代号', () => {
    const zhPath = resolve(ADMIN_SRC, 'components/ui/route-state-messages.zh-CN.json')
    const enPath = resolve(ADMIN_SRC, 'components/ui/route-state-messages.en.json')
    expect(existsSync(zhPath), '缺少 route-state-messages.zh-CN.json').toBe(true)
    expect(existsSync(enPath), '缺少 route-state-messages.en.json').toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `禁止泄露内部编号或调试字样：${k}`).not.toMatch(/\b(?:UI-DK-00|D05|D12|D17|D18|D34|D41|R3|I3)\b|模拟|原型演示/i)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · 全部 6 路由 loading.tsx 渲染 aria-busy 骨架屏、支持 reduced-motion 且不重复渲染 <main>', async (locale) => {
    for (const route of TARGET_ROUTES) {
      const mod = await loadModule<{ default: ComponentType }>(`app/${route}/loading.tsx`)
      await mountWithIntl(locale, h(mod.default))

      const region = host.querySelector<HTMLElement>('[data-route-state="loading"]')
      expect(region, `${route}/loading.tsx 缺少 data-route-state="loading"`).not.toBeNull()
      expect(region?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main'), `${route}/loading.tsx 不得渲染重复 <main> 地标`).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s · 全部 6 路由 error.tsx 渲染 role="alert"、可聚焦 >=44px 重试按钮调用 reset()、提供首页链接且绝不泄露内部错误堆栈',
    async (locale) => {
      for (const route of TARGET_ROUTES) {
        const mod = await loadModule<{ default: ComponentType<RouteErrorBoundaryProps> }>(`app/${route}/error.tsx`)
        const reset = vi.fn()
        const leakyError = Object.assign(new Error('FATAL postgres://secret:pass@db.internal/app SELECT * FROM users'), {
          digest: 'DIGEST_94821',
          stack: 'Error: secret-stack-frame\n    at /srv/app/internal/secret.ts:42:9',
        })

        await mountWithIntl(locale, h(mod.default, { error: leakyError, reset }))

        const container = host.querySelector<HTMLElement>('[data-route-state="error"]')
        expect(container, `${route}/error.tsx 缺少 data-route-state="error"`).not.toBeNull()
        expect(host.querySelector('main'), `${route}/error.tsx 不得渲染重复 <main> 地标`).toBeNull()

        const alertEl = host.querySelector<HTMLElement>('[role="alert"]')
        expect(alertEl, `${route}/error.tsx 缺少 role="alert"`).not.toBeNull()

        // 绝不泄露原始 error.message、堆栈或数据库凭据
        const fullText = host.textContent ?? ''
        expect(fullText).not.toContain('postgres://')
        expect(fullText).not.toContain('secret-stack-frame')
        expect(fullText).not.toContain('SELECT * FROM users')
        expect(fullText).not.toContain('/srv/app/internal')
        if (locale === 'en') {
          expect(fullText).not.toMatch(/[\u4e00-\u9fff]/)
        }

        // 可聚焦 >=44px 重试按钮准确调用 reset()
        const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
        expect(retryBtn, `${route}/error.tsx 缺少重试按钮`).not.toBeNull()
        expect(retryBtn?.type).toBe('button')
        expect(retryBtn?.disabled).toBe(false)
        expect(retryBtn?.tabIndex).toBeGreaterThanOrEqual(0)
        expect(retryBtn?.className).toContain('min-h-11')

        retryBtn?.focus()
        expect(document.activeElement).toBe(retryBtn)
        await act(async () => retryBtn?.click())
        expect(reset).toHaveBeenCalledTimes(1)

        // 返回首页链接存在且指向 /
        const homeLink = host.querySelector<HTMLAnchorElement>('a[data-route-action="home"]')
        expect(homeLink?.getAttribute('href')).toBe('/')
      }
    },
  )
})
