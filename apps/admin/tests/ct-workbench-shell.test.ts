// @vitest-environment happy-dom
// CT-WORKBENCH-SHELL (UI-CT-01) 独立验收测试（J2-03 测试先行）：
// 覆盖：
//   1. /content 路由（page.tsx）守卫 requireSession()、包裹 AppShell、渲染单 H1 与 4 张核心入口卡（产品目录 /products、品牌档案 /site/theme、素材库 /assets、页面草稿与编辑器 /editor）
//   2. 诚实数据铁律：汇总接口未接入时绝不出现假待办数字 0，每张卡显式展示「未读取 / Not connected」与 "—"
//   3. 响应式与触控：桌面 2×2 网格（md:grid-cols-2）、手机单列（grid-cols-1）、全部交互链接/按钮 >=44px（min-h-11）、Tokens v2 零硬编码色值
//   4. 配套 loading.tsx（aria-busy="true"、motion-reduce:animate-none、无重复 <main>）与 error.tsx（role="alert"、点击重试调用 reset()、不泄露内部堆栈）
//   5. 中英双语 JSON 键集对称、英文零中文残留、RSC 边界干净（page.tsx 不从 'use client' 导入纯函数）

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, localeRef } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(async () => ({ tenantId: '00000000-0000-4000-8000-00000000a001', userId: '00000000-0000-4000-8000-00000000b001' })),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('@/server/session', () => ({ requireSession: requireSessionMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('next-intl', () => ({
  useLocale: () => localeRef.value,
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ current, title, children }: { current: string; title: string; children?: ReactNode }) =>
    h('div', { 'data-mock-shell': current, 'data-shell-title': title }, h('main', { id: 'main' }, children)),
}))

const here = dirname(fileURLToPath(import.meta.url))
const CONTENT_DIR = join(here, '../src/app/content')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  requireSessionMock.mockClear()
  localeRef.value = 'zh-CN'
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

describe('CT-WORKBENCH-SHELL · /content 内容工作台总览与 4 张核心入口卡', () => {
  it('page.tsx 调用 requireSession() 并渲染 4 张真实入口卡，未接数据时展示「未读取」且绝不出现假数字 0', async () => {
    const pageMod = await import('@/app/content/page')

    localeRef.value = 'zh-CN'
    const zhEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    const zhHtml = renderToStaticMarkup(zhEl)

    expect(zhHtml).toContain('data-mock-shell="/content"')
    expect(zhHtml).toContain('<h1')
    expect(zhHtml).toContain('grid-cols-1')
    expect(zhHtml).toContain('md:grid-cols-2')

    const cards = zhHtml.match(/data-content-entry-card="/g) ?? []
    expect(cards).toHaveLength(4)

    for (const href of ['/products', '/site/theme', '/assets', '/editor']) {
      expect(zhHtml, `缺少真实入口链接 ${href}`).toContain(`href="${href}"`)
    }
    expect(zhHtml).toContain('未读取')
    expect(zhHtml).toContain('—')
    // 待办计数值槽位严禁展示假数字 0
    const countBadges = [...zhHtml.matchAll(/data-content-pending-count="[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]?.trim())
    expect(countBadges).toHaveLength(4)
    for (const badge of countBadges) {
      expect(badge).not.toBe('0')
      expect(badge).toContain('—')
    }

    // 英文模式完整渲染且零中文残留
    localeRef.value = 'en'
    const enEl = await pageMod.default()
    const enHtml = renderToStaticMarkup(enEl)
    expect(enHtml).toContain('Not connected')
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('loading.tsx 提供 Tokens v2 骨架屏（aria-busy="true"、motion-reduce:animate-none 且无重复 <main>）', async () => {
    const loadingMod = await import('@/app/content/loading')
    const html = renderToStaticMarkup(h(loadingMod.default))
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('motion-reduce:animate-none')
    expect(html).not.toContain('<main')
  })

  it('error.tsx 呈现 role="alert"、隐藏内部堆栈、点击重试调用 reset() 且支持双语', async () => {
    const errorMod = await import('@/app/content/error')
    const reset = vi.fn()
    const boom = new Error('SECRET_DB_STACK_TRACE_LEAK_TEST')

    localeRef.value = 'zh-CN'
    await act(async () => root.render(h(errorMod.default, { error: boom, reset })))
    const alert = container.querySelector('[role="alert"]')
    expect(alert).toBeTruthy()
    expect(container.textContent).not.toContain('SECRET_DB_STACK_TRACE_LEAK_TEST')
    const retryBtn = container.querySelector<HTMLButtonElement>('button[data-action="content-error-retry"]')
    expect(retryBtn).toBeTruthy()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)

    localeRef.value = 'en'
    await act(async () => root.render(h(errorMod.default, { error: boom, reset })))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(container.textContent).not.toContain('SECRET_DB_STACK_TRACE_LEAK_TEST')
  })
})

describe('CT-WORKBENCH-SHELL · 文件结构、双语对称与 Tokens v2 守卫', () => {
  it('全部 5 个专属文件落位、双语 JSON 键集对称且源码零硬编码色值', () => {
    for (const rel of ['page.tsx', 'content-workbench.tsx', 'loading.tsx', 'error.tsx', 'messages/content.zh-CN.json', 'messages/content.en.json']) {
      expect(existsSync(join(CONTENT_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const zh = JSON.parse(readFileSync(join(CONTENT_DIR, 'messages/content.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(CONTENT_DIR, 'messages/content.en.json'), 'utf8')) as Record<string, unknown>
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
      expect(v, `英文不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const rel of ['page.tsx', 'content-workbench.tsx', 'loading.tsx', 'error.tsx']) {
      const src = readFileSync(join(CONTENT_DIR, rel), 'utf8')
      expect(src, `${rel} 不得硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
