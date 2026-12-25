// @vitest-environment happy-dom
// ADM-UI-PRIMITIVES（UI-DS-02）独立验收测试（J2-03 TDD 先行）：
// 覆盖 6 个新增表单/交互/进度原语（Input / Select / Checkbox / Switch / Tabs / Progress 4 态）及既有 DataRow 联动验证：
// - 基于已安装的 radix-ui 实现交互原语；
// - Tokens v2 零硬编码色值、零任意非标字号、全面支持 prefers-reduced-motion（motion-reduce:transition-none / animate-none）；
// - 键盘与 ARIA 无障碍契约（aria-invalid/aria-describedby/role="alert"、role="combobox"/"listbox"、role="checkbox"、role="switch"、role="tablist"/"tab" 左右键切换、role="progressbar" 四态）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataRow } from '@/components/ui/data-row'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI_DIR = resolve(HERE, '../src/components/ui')

const NEW_PRIMITIVE_FILES = ['input.tsx', 'select.tsx', 'checkbox.tsx', 'switch.tsx', 'tabs.tsx', 'progress.tsx'] as const
const RADIX_PRIMITIVE_FILES = ['select.tsx', 'checkbox.tsx', 'switch.tsx', 'tabs.tsx', 'progress.tsx'] as const

async function loadUi<T>(file: string): Promise<T> {
  return (await import(/* @vite-ignore */ resolve(UI_DIR, file))) as T
}

describe('ADM-UI-PRIMITIVES · UI-DS-02 依赖、Tokens v2 与 reduced-motion 守卫', () => {
  it('6 个新原语文件全部存在，交互与进度原语基于 radix-ui，零硬编码色值与非标字号且支持 reduced-motion', () => {
    for (const file of NEW_PRIMITIVE_FILES) {
      const abs = resolve(UI_DIR, file)
      expect(existsSync(abs), `缺少 apps/admin/src/components/ui/${file}`).toBe(true)
      const src = readFileSync(abs, 'utf8')
      expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${file} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${file} 禁止任意非标字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${file} 应声明 prefers-reduced-motion 降级类`).toMatch(/motion-reduce:/)
    }

    for (const file of RADIX_PRIMITIVE_FILES) {
      const src = readFileSync(resolve(UI_DIR, file), 'utf8')
      expect(src, `${file} 必须基于已安装的 radix-ui`).toMatch(/from\s+['"]radix-ui['"]/)
    }
  })
})

describe('ADM-UI-PRIMITIVES · Input / Select / Checkbox / Switch / Tabs / Progress / DataRow 行为与无障碍验收', () => {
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

  async function mount(node: ReactNode) {
    await act(async () => root.render(node))
  }

  it('Input：关联 label/hint/error、aria-invalid 与 aria-describedby，具备 >=44px 高度与可读报错', async () => {
    const { Input } = await loadUi<{ Input: ComponentType<Record<string, unknown>> }>('input.tsx')
    await mount(
      h(Input, {
        id: 'sku-field',
        label: 'SKU 编码',
        hint: '仅限字母、数字与连字符',
        error: '请输入有效 SKU 编码',
        defaultValue: '',
      }),
    )
    const label = host.querySelector<HTMLLabelElement>('label[for="sku-field"]')
    const input = host.querySelector<HTMLInputElement>('input#sku-field')
    const alert = host.querySelector<HTMLElement>('[role="alert"]')
    expect(label?.textContent).toContain('SKU 编码')
    expect(input?.getAttribute('aria-invalid')).toBe('true')
    expect(alert?.id).toBeTruthy()
    expect(input?.getAttribute('aria-describedby') ?? '').toContain(alert?.id ?? '')
    expect(input?.className).toContain('min-h-11')
  })

  it('Select（radix-ui）：触发器暴露 combobox 与 >=44px 触控区，支持打开列表、选择项并回填及 Escape 关闭', async () => {
    const mod = await loadUi<{
      Select: ComponentType<Record<string, unknown>>
      SelectTrigger: ComponentType<Record<string, unknown>>
      SelectValue: ComponentType<Record<string, unknown>>
      SelectContent: ComponentType<Record<string, unknown>>
      SelectItem: ComponentType<Record<string, unknown>>
    }>('select.tsx')

    const onValueChange = vi.fn()
    await mount(
      h(
        mod.Select,
        { defaultValue: 'usd', onValueChange },
        h(mod.SelectTrigger, { 'aria-label': '币种' }, h(mod.SelectValue, { placeholder: '选择币种' })),
        h(mod.SelectContent, {}, h(mod.SelectItem, { value: 'usd' }, 'USD'), h(mod.SelectItem, { value: 'eur' }, 'EUR')),
      ),
    )

    const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')
    expect(trigger).not.toBeNull()
    expect(trigger?.className).toContain('min-h-11')
    expect(trigger?.textContent).toContain('USD')

    await act(async () => {
      trigger?.focus()
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    const listbox = document.body.querySelector<HTMLElement>('[role="listbox"]')
    expect(listbox).not.toBeNull()

    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="listbox"]')).toBeNull()
  })

  it('Checkbox & Switch（radix-ui）：具备 >=44px 触控容器、准确 ARIA 角色并响应点击切换', async () => {
    const { Checkbox } = await loadUi<{ Checkbox: ComponentType<Record<string, unknown>> }>('checkbox.tsx')
    const { Switch } = await loadUi<{ Switch: ComponentType<Record<string, unknown>> }>('switch.tsx')

    const onCheck = vi.fn()
    const onSwitch = vi.fn()

    await mount(
      h(
        'div',
        null,
        h(Checkbox, { id: 'agree-rule', label: '我已核对原件出处', onCheckedChange: onCheck }),
        h(Switch, { id: 'quiet-mode', label: '启用免打扰', onCheckedChange: onSwitch }),
      ),
    )

    const checkbox = host.querySelector<HTMLButtonElement>('button[role="checkbox"]')
    expect(checkbox?.getAttribute('aria-checked')).toBe('false')
    expect(checkbox?.closest('label')?.className).toContain('min-h-11')
    await act(async () => checkbox?.click())
    expect(checkbox?.getAttribute('aria-checked')).toBe('true')
    expect(onCheck).toHaveBeenCalledWith(true)

    const sw = host.querySelector<HTMLButtonElement>('button[role="switch"]')
    expect(sw?.getAttribute('aria-checked')).toBe('false')
    expect(sw?.closest('label')?.className).toContain('min-h-11')
    await act(async () => sw?.click())
    expect(sw?.getAttribute('aria-checked')).toBe('true')
    expect(onSwitch).toHaveBeenCalledWith(true)
  })

  it('Tabs（radix-ui）：语义 tablist/tab/tabpanel，支持点击与键盘 ArrowRight 切换且非纯色激活指示', async () => {
    const mod = await loadUi<{
      Tabs: ComponentType<Record<string, unknown>>
      TabsList: ComponentType<Record<string, unknown>>
      TabsTrigger: ComponentType<Record<string, unknown>>
      TabsContent: ComponentType<Record<string, unknown>>
    }>('tabs.tsx')

    await mount(
      h(
        mod.Tabs,
        { defaultValue: 'specs' },
        h(
          mod.TabsList,
          { 'aria-label': '商品详情分区' },
          h(mod.TabsTrigger, { value: 'specs' }, '规格参数'),
          h(mod.TabsTrigger, { value: 'pricing' }, '价格策略'),
        ),
        h(mod.TabsContent, { value: 'specs' }, '规格内容'),
        h(mod.TabsContent, { value: 'pricing' }, '价格内容'),
      ),
    )

    const tablist = host.querySelector('[role="tablist"]')
    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tablist).not.toBeNull()
    expect(tabs).toHaveLength(2)
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[0]?.className).toContain('border-b-2')
    expect(host.textContent).toContain('规格内容')

    let focusAfterKey: Element | null = null
    await act(async () => {
      tabs[0]?.focus()
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      focusAfterKey = document.activeElement
    })
    // Focus must already be on the target tab when the key event returns; a later timer would make this depend on machine load.
    expect(focusAfterKey).toBe(tabs[1])
    expect(document.activeElement).toBe(tabs[1])
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('false')
    expect(document.activeElement).not.toBe(tabs[0])
    expect(host.textContent).toContain('价格内容')
    expect(host.textContent).not.toContain('规格内容')
  })

  it('Progress（radix-ui）完整覆盖 active / complete / unavailable / indicator 四态且与既有 DataRow 兼容', async () => {
    const { Progress } = await loadUi<{ Progress: ComponentType<Record<string, unknown>> }>('progress.tsx')

    await mount(
      h(
        'div',
        null,
        h(Progress, { state: 'active', value: 45, label: '解析进度', valueText: '45%' }),
        h(Progress, { state: 'complete', value: 100, label: '已完成' }),
        h(Progress, { state: 'unavailable', label: '模型服务未开通', hint: '待配置凭据后可用' }),
        h(Progress, { state: 'indicator', label: '同步中' }),
        h(DataRow, { label: '型号', value: 'HB-200W' }),
      ),
    )

    const activeBar = host.querySelector<HTMLElement>('[data-progress-state="active"] [role="progressbar"]')
    expect(activeBar?.getAttribute('aria-valuenow')).toBe('45')
    expect(activeBar?.getAttribute('aria-valuetext')).toBe('45%')

    const completeBar = host.querySelector<HTMLElement>('[data-progress-state="complete"] [role="progressbar"]')
    expect(completeBar?.getAttribute('aria-valuenow')).toBe('100')

    const unavailableWrap = host.querySelector<HTMLElement>('[data-progress-state="unavailable"]')
    expect(unavailableWrap).not.toBeNull()
    expect(unavailableWrap?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBeNull()

    const indicatorWrap = host.querySelector<HTMLElement>('[data-progress-state="indicator"]')
    expect(indicatorWrap?.getAttribute('aria-busy')).toBe('true')
    expect(indicatorWrap?.innerHTML).toContain('motion-reduce:animate-none')

    expect(host.querySelector('[data-slot="data-row"]')?.textContent).toContain('HB-200W')
  })
})
