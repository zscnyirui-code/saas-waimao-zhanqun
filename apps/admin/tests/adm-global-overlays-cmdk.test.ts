// @vitest-environment happy-dom
// ADM-GLOBAL-OVERLAYS-CMDK 独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. 命令面板路由扁平化与双语实时过滤（严格来源 DESKTOP_NAV，绝不编造路由）；
// 2. 原生 <dialog> 全局命令面板：点击 / Ctrl+K / Cmd+K 打开（输入框与 IME 不劫持）、上下键选择、Enter 跳转、Esc/关闭归焦；
// 3. 原生 <dialog> 快捷分享弹层：当前页面链接构建、复制成功/失败 live region 反馈（按钮不禁用）、关闭归焦；
// 4. AppShell 轻量挂载与双语字典一致性（零网络请求、零本地存储、无内部代号残留）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_NAV, type NavItem } from '@/components/nav'

const IntlProvider = NextIntlClientProvider as ComponentType<{
  locale: string
  messages: (typeof MESSAGES)[EnabledAdminLocale]
  timeZone: string
  children?: ReactNode
}>

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../src')
const uiDir = join(srcDir, 'components/ui')

interface CommandRouteEntry {
  key: string
  href: string
  label: string
  groupLabel?: string
  keywords: readonly string[]
}

interface CommandPaletteModule {
  flattenNavCommands: (items: readonly NavItem[], locale: string) => CommandRouteEntry[]
  filterNavCommands: (entries: readonly CommandRouteEntry[], query: string) => CommandRouteEntry[]
  CommandPalette: ComponentType<{
    items: readonly NavItem[]
    current: string
    locale?: string
    onNavigate?: (href: string) => void
  }>
}

interface QuickShareModule {
  buildShareUrl: (currentPath: string, origin?: string) => string
  QuickShareDialog: ComponentType<{
    current: string
    pageTitle: string
    locale?: string
    copyText?: (text: string) => Promise<void>
  }>
}

async function loadUiModule<T>(filename: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(uiDir, filename))) as T
}

function collectExpectedHrefs(items: readonly NavItem[]): string[] {
  const hrefs: string[] = []
  for (const item of items) {
    hrefs.push(item.href)
    if (item.children) {
      for (const child of item.children) hrefs.push(child.href)
    }
  }
  return hrefs
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('ADM-GLOBAL-OVERLAYS-CMDK · 源码文件与双语字典卫生', () => {
  it('新增组件与双语字典文件均存在，且中英文键集合一致、英文无中文、无内部代号', () => {
    for (const rel of ['command-palette.tsx', 'quick-share-dialog.tsx', 'overlays-messages.zh-CN.json', 'overlays-messages.en.json']) {
      expect(existsSync(join(uiDir, rel)), `缺少 ${rel}`).toBe(true)
    }

    const zh = JSON.parse(readFileSync(join(uiDir, 'overlays-messages.zh-CN.json'), 'utf8')) as Record<string, string>
    const en = JSON.parse(readFileSync(join(uiDir, 'overlays-messages.en.json'), 'utf8')) as Record<string, string>
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k}`).not.toMatch(/OG02|OS01|原型|模拟|prototype/i)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k}`).not.toMatch(/OG02|OS01|prototype/i)
    }
  })

  it('AppShell 轻量挂载 CommandPalette 与 QuickShareDialog 且保留外壳无障碍与触控高度基线', () => {
    const shell = readFileSync(join(srcDir, 'components/app-shell.tsx'), 'utf8')
    expect(shell).toContain('CommandPalette')
    expect(shell).toContain('QuickShareDialog')
    expect(shell).toContain('DESKTOP_NAV')
    expect(shell).toContain('MOBILE_NAV')
    expect(shell).toContain('min-h-10')
    expect(shell).toContain('id="main"')
  })
})

describe('ADM-GLOBAL-OVERLAYS-CMDK · 命令面板路由与交互（原生 <dialog>）', () => {
  const network = vi.fn()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    network.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', network)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(network).not.toHaveBeenCalled()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it('flattenNavCommands 严格映射 DESKTOP_NAV 全部真实路由，filterNavCommands 支持中英文及路径过滤', async () => {
    const { flattenNavCommands, filterNavCommands } = await loadUiModule<CommandPaletteModule>('command-palette.tsx')
    const expectedHrefs = collectExpectedHrefs(DESKTOP_NAV)

    const zhEntries = flattenNavCommands(DESKTOP_NAV, 'zh-CN')
    expect(zhEntries.map((entry) => entry.href)).toEqual(expectedHrefs)

    const enEntries = flattenNavCommands(DESKTOP_NAV, 'en')
    expect(enEntries.map((entry) => entry.href)).toEqual(expectedHrefs)
    for (const entry of enEntries) {
      expect(entry.label).not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 跨语言搜索真实子路由
    expect(filterNavCommands(zhEntries, 'releases').some((entry) => entry.href === '/site/releases')).toBe(true)
    expect(filterNavCommands(enEntries, '发布记录').some((entry) => entry.href === '/site/releases')).toBe(true)
    expect(filterNavCommands(zhEntries, 'wallet').some((entry) => entry.href === '/wallet')).toBe(true)
    expect(filterNavCommands(zhEntries, 'zzz-no-such-route-xyz')).toEqual([])
  })

  it.each(['zh-CN', 'en'] as const)(
    'CommandPalette (%s)：点击与 Ctrl+K 打开、输入框不劫持、方向键+Enter 跳转、Esc/关闭归焦',
    async (locale: EnabledAdminLocale) => {
      const { CommandPalette } = await loadUiModule<CommandPaletteModule>('command-palette.tsx')
      const onNavigate = vi.fn()

      await act(async () => {
        root.render(
          h(
            StrictMode,
            null,
            h(
              IntlProvider,
              { locale, messages: MESSAGES[locale], timeZone: 'UTC' },
              h(
                'div',
                null,
                h('input', { id: 'external-editor-input', type: 'text', 'aria-label': 'External input' }),
                h(CommandPalette, { items: DESKTOP_NAV, current: '/site/releases', locale, onNavigate }),
              ),
            ),
          ),
        )
      })

      const trigger = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-command-palette"]')
      const dialog = host.querySelector<HTMLDialogElement>('dialog#adm-command-palette')
      const externalInput = host.querySelector<HTMLInputElement>('#external-editor-input')
      expect(trigger).not.toBeNull()
      expect(dialog).not.toBeNull()
      expect(externalInput).not.toBeNull()
      if (!trigger || !dialog || !externalInput) return

      // 原生 <dialog> 不加冗余 role="dialog" / aria-modal
      expect(dialog.getAttribute('role')).toBeNull()
      expect(dialog.getAttribute('aria-modal')).toBeNull()
      expect(trigger.className).toContain('min-h-11')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(dialog.open).toBe(false)

      // 焦点位于外部输入框时，Ctrl+K 不劫持输入
      externalInput.focus()
      await act(async () => {
        externalInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
      })
      expect(dialog.open).toBe(false)

      // 焦点在非输入元素时，Ctrl+K 打开命令面板并聚焦搜索框
      trigger.focus()
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))
      })
      expect(dialog.open).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      const searchInput = dialog.querySelector<HTMLInputElement>('#adm-cmdk-input')
      expect(searchInput).not.toBeNull()
      if (!searchInput) return
      expect(document.activeElement).toBe(searchInput)

      // 输入过滤关键词 -> 下移选择 -> Enter 触发跳转并关闭
      await act(async () => {
        setNativeInputValue(searchInput, 'site')
      })
      const options = dialog.querySelectorAll<HTMLElement>('[role="option"]')
      expect(options.length).toBeGreaterThanOrEqual(4)

      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      })
      expect(options[1]?.getAttribute('aria-selected')).toBe('true')

      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      expect(onNavigate).toHaveBeenCalledTimes(1)
      expect(onNavigate.mock.calls[0]?.[0]).toMatch(/^\/site/)
      expect(dialog.open).toBe(false)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')

      // 再次点击打开 -> 搜索无匹配展示空态 -> 关闭并归焦触发按钮
      await act(async () => trigger.click())
      expect(dialog.open).toBe(true)
      await act(async () => {
        setNativeInputValue(searchInput, 'no-matching-route-999')
      })
      expect(dialog.querySelectorAll('[role="option"]').length).toBe(0)
      expect(dialog.querySelector('[role="status"]')?.textContent?.trim()).toBeTruthy()

      await act(async () => {
        dialog.close()
      })
      expect(dialog.open).toBe(false)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
    },
  )
})

describe('ADM-GLOBAL-OVERLAYS-CMDK · 快捷分享弹层（原生 <dialog> + mwg copy-button）', () => {
  const network = vi.fn()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    network.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', network)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(network).not.toHaveBeenCalled()
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })

  it('buildShareUrl 规范拼接来源与路径，无 origin 时保留安全相对路径', async () => {
    const { buildShareUrl } = await loadUiModule<QuickShareModule>('quick-share-dialog.tsx')
    expect(buildShareUrl('/site/releases', 'https://admin.example.invalid/')).toBe('https://admin.example.invalid/site/releases')
    expect(buildShareUrl('quotes', 'https://admin.example.invalid')).toBe('https://admin.example.invalid/quotes')
    expect(buildShareUrl('/settings', '')).toBe('/settings')
  })

  it.each(['zh-CN', 'en'] as const)(
    'QuickShareDialog (%s)：展示链接、复制成功/失败均通过按钮外 role="status" 播报且不禁用按钮、关闭归焦',
    async (locale: EnabledAdminLocale) => {
      const { QuickShareDialog } = await loadUiModule<QuickShareModule>('quick-share-dialog.tsx')
      const copyText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))

      await act(async () => {
        root.render(
          h(
            StrictMode,
            null,
            h(
              IntlProvider,
              { locale, messages: MESSAGES[locale], timeZone: 'UTC' },
              h(QuickShareDialog, { current: '/site/releases', pageTitle: 'Releases', locale, copyText }),
            ),
          ),
        )
      })

      const trigger = host.querySelector<HTMLButtonElement>('button[aria-controls="adm-quick-share-dialog"]')
      const dialog = host.querySelector<HTMLDialogElement>('dialog#adm-quick-share-dialog')
      expect(trigger).not.toBeNull()
      expect(dialog).not.toBeNull()
      if (!trigger || !dialog) return

      expect(dialog.getAttribute('role')).toBeNull()
      expect(dialog.getAttribute('aria-modal')).toBeNull()
      expect(trigger.className).toContain('min-h-11')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')

      trigger.focus()
      await act(async () => trigger.click())
      expect(dialog.open).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')

      const urlInput = dialog.querySelector<HTMLInputElement>('#adm-share-url')
      const copyBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="copy-share-url"]')
      const liveStatus = dialog.querySelector<HTMLElement>('[role="status"]')
      expect(urlInput?.readOnly).toBe(true)
      expect(urlInput?.value).toContain('/site/releases')
      expect(copyBtn).not.toBeNull()
      expect(liveStatus).not.toBeNull()
      if (!copyBtn || !liveStatus) return
      // live region 在按钮外部（mwg: copy-button）
      expect(copyBtn.contains(liveStatus)).toBe(false)

      // 1) 复制成功：按钮保持可点击，live region 播报成功
      await act(async () => copyBtn.click())
      expect(copyText).toHaveBeenCalledTimes(1)
      expect(copyText.mock.calls[0]?.[0]).toContain('/site/releases')
      expect(copyBtn.disabled).toBe(false)
      expect(liveStatus.textContent?.trim()).toBeTruthy()
      const okMsg = liveStatus.textContent?.trim()

      // 2) 复制失败：诚实播报失败提示，仍可重试
      await act(async () => copyBtn.click())
      expect(copyText).toHaveBeenCalledTimes(2)
      expect(copyBtn.disabled).toBe(false)
      expect(liveStatus.textContent?.trim()).toBeTruthy()
      expect(liveStatus.textContent?.trim()).not.toBe(okMsg)

      if (locale === 'en') {
        expect(dialog.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 3) 关闭并归焦触发按钮
      await act(async () => dialog.close())
      expect(dialog.open).toBe(false)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
    },
  )
})
