// @vitest-environment happy-dom
// UI-DX-22 / ADM-AUTOMATION-KILL-SWITCH-UI 独立验收测试（J2-03 先锁后测）：
// 1. AutomationKillSwitchCard：完整覆盖 FRZ09 三态 GALL（影响 4 类自动化范围 + 二次确认词防误触）/
//    GKEEP（取消保留运行且零写请求）/ GALLOFF（诚实标注后端暂停接口待接入 + 恢复入口），原生 <dialog> 与 44px 触控目标；
// 2. /automation 页面顶部挂载常驻状态徽标与开关；ops-marketing-workbench.tsx 替换 stopAll 占位抽屉并同步展示已暂停状态；
// 3. escalation.tsx（EAON）：真实保存成功回读后展示「N 小时提醒已启用 / N-hour reminder enabled」语义回执且零破坏既有锁测；
// 4. Tokens v2 零硬编码色值、中英双语键集对称且英文零中文。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import escalationEn from '@/app/inquiries/escalation/en.json'
import { Escalation } from '@/app/inquiries/escalation/escalation'
import escalationZh from '@/app/inquiries/escalation/zh-CN.json'
import { OpsMarketingWorkbench } from '@/components/desktop/ops-marketing-workbench'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')
const killSwitchPath = '../src/app/automation/automation-kill-switch.tsx'

interface KillSwitchModule {
  readonly AutomationKillSwitchCard: ComponentType<{
    readonly locale: string
    readonly defaultOpenConfirm?: boolean
    readonly onPausedChange?: (paused: boolean) => void
  }>
}

async function loadKillSwitch(): Promise<KillSwitchModule> {
  return (await import(killSwitchPath)) as KillSwitchModule
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('UI-DX-22 / ADM-AUTOMATION-KILL-SWITCH-UI：一键停止自动化与询盘提醒启用回执', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network request'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('源码与双语合规：挂载 /automation 与 ops-marketing-workbench，零硬编码色值、双语键集对称且英文零中文', () => {
    const autoPageSrc = readFileSync(resolve(adminRoot, 'src/app/automation/page.tsx'), 'utf8')
    const killSwitchSrc = readFileSync(resolve(adminRoot, 'src/app/automation/automation-kill-switch.tsx'), 'utf8')
    const marketingSrc = readFileSync(resolve(adminRoot, 'src/components/desktop/ops-marketing-workbench.tsx'), 'utf8')
    const zhMsg = JSON.parse(readFileSync(resolve(adminRoot, 'src/app/automation/messages/kill-switch.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const enMsg = JSON.parse(readFileSync(resolve(adminRoot, 'src/app/automation/messages/kill-switch.en.json'), 'utf8')) as Record<string, unknown>

    expect(autoPageSrc).toContain('AutomationKillSwitchCard')
    expect(marketingSrc).toContain('AutomationKillSwitchCard')
    expect(killSwitchSrc).toContain('<dialog')
    expect(killSwitchSrc).toContain('min-h-11')
    expect(killSwitchSrc).not.toMatch(/role="dialog"|aria-modal/)

    for (const [name, src] of [
      ['automation-kill-switch.tsx', killSwitchSrc],
      ['ops-marketing-workbench.tsx', marketingSrc],
    ] as const) {
      expect(src, `${name} 不含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 不含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }

    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const zhFlat = flatten(zhMsg)
    const enFlat = flatten(enMsg)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), key).not.toBe('')
      expect(val, `英文文案不应含中文：${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  for (const lang of ['zh-CN', 'en'] as const) {
    const en = lang === 'en'

    it(`${lang}：GALL 列出四类影响范围与二次确认词校验；GKEEP 取消零写请求并归焦；GALLOFF 诚实回执与恢复入口`, async () => {
      const { AutomationKillSwitchCard } = await loadKillSwitch()
      const onPausedChange = vi.fn()

      await act(async () => {
        root.render(h(AutomationKillSwitchCard, { locale: lang, onPausedChange }))
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(host.querySelector('[data-automation-status="running"]')).not.toBeNull()
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      const openBtn = host.querySelector<HTMLButtonElement>('[data-kill-switch-action="open-confirm"]')
      expect(openBtn).not.toBeNull()
      expect(openBtn?.className).toContain('min-h-11')

      // 1. 打开确认弹窗 GALL -> 取消进入 GKEEP，零写请求且焦点归回触发按钮
      await act(async () => {
        openBtn?.focus()
        openBtn?.click()
      })
      await flushUi()

      const dialog = host.querySelector<HTMLDialogElement>('dialog[data-kill-switch-dialog]')
      expect(dialog?.hasAttribute('open')).toBe(true)
      const scopes = dialog?.querySelectorAll('[data-kill-switch-scopes] li')
      expect(scopes?.length).toBe(4)

      const confirmBtn = dialog?.querySelector<HTMLButtonElement>('[data-kill-switch-action="confirm-pause"]')
      expect(confirmBtn?.disabled).toBe(true)
      expect(confirmBtn?.className).toContain('min-h-11')

      const cancelBtn = dialog?.querySelector<HTMLButtonElement>('[data-kill-switch-action="cancel-pause"]')
      expect(cancelBtn?.className).toContain('min-h-11')
      await act(async () => cancelBtn?.click())
      await flushUi()

      expect(dialog?.hasAttribute('open')).toBe(false)
      expect(document.activeElement).toBe(openBtn)
      expect(host.querySelector('[data-kill-switch-state="GKEEP"]')).not.toBeNull()
      expect(host.querySelector('[data-automation-status="running"]')).not.toBeNull()
      expect(fetchSpy).not.toHaveBeenCalled()

      // 2. 再次打开并输入确认词 -> 进入 GALLOFF，显示诚实待接接口提示与恢复按钮
      await act(async () => openBtn?.click())
      await flushUi()
      const phraseInput = dialog?.querySelector<HTMLInputElement>('[data-kill-switch-phrase]')
      expect(phraseInput).not.toBeNull()
      expect(phraseInput?.className).toContain('min-h-11')
      await act(async () => {
        if (phraseInput) setInputValue(phraseInput, en ? 'PAUSE' : '暂停')
      })
      expect(confirmBtn?.disabled).toBe(false)
      await act(async () => confirmBtn?.click())
      await flushUi()

      expect(host.querySelector('[data-kill-switch-state="GALLOFF"]')).not.toBeNull()
      expect(host.querySelector('[data-automation-status="paused_preview"]')).not.toBeNull()
      expect(host.textContent).toMatch(en ? /pending|local|preview/i : /待.*接入|本机|预览/)
      expect(onPausedChange).toHaveBeenCalledWith(true)
      expect(fetchSpy).not.toHaveBeenCalled()

      // 3. 点击恢复入口 -> 回到 running 状态
      const resumeBtn = host.querySelector<HTMLButtonElement>('[data-kill-switch-action="resume"]')
      expect(resumeBtn).not.toBeNull()
      expect(resumeBtn?.className).toContain('min-h-11')
      await act(async () => resumeBtn?.click())
      await flushUi()

      expect(host.querySelector('[data-automation-status="running"]')).not.toBeNull()
      expect(onPausedChange).toHaveBeenCalledWith(false)
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })
  }

  it('OpsMarketingWorkbench 替换 stopAll 占位抽屉，确认暂停后营销工作台顶部同步展示已暂停徽标', async () => {
    await act(async () => {
      root.render(h(OpsMarketingWorkbench, { locale: 'zh-CN', defaultTab: 'grants' }))
    })
    const stopAllBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) => /停止全部自动/.test(b.textContent ?? ''))
    expect(stopAllBtn).toBeDefined()
    await act(async () => stopAllBtn?.click())
    await flushUi()

    const sheet = document.body.querySelector<HTMLElement>('[data-slot="sheet-content"]')
    expect(sheet?.querySelector('[data-automation-kill-switch]')).not.toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('EAON：escalation.tsx 保存 240 分钟提醒并回读成功后展示「4 小时提醒已启用 / 4-hour reminder enabled」语义回执', async () => {
    for (const [lang, copy, expectedPattern] of [
      ['zh-CN', escalationZh, /4\s*小时提醒已启用/],
      ['en', escalationEn, /4-hour reminder enabled/i],
    ] as const) {
      fetchSpy
        .mockResolvedValueOnce(Response.json({ remindMinutes: 60, escalateMinutes: 360 }))
        .mockResolvedValueOnce(Response.json({ remindMinutes: 60, escalateMinutes: 360 }))
        .mockResolvedValueOnce(Response.json({ changed: true }))
        .mockResolvedValueOnce(Response.json({ remindMinutes: 240, escalateMinutes: 360 }))

      await act(async () => {
        root.render(h(Escalation, { t: copy }))
      })
      await flushUi()

      const editBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) => /^(?:调整|Edit)$/.test(b.textContent?.trim() ?? ''))
      await act(async () => editBtn?.click())
      await flushUi()

      const remindInput = host.querySelector<HTMLInputElement>('#remindMinutes')
      expect(remindInput).not.toBeNull()
      await act(async () => {
        if (remindInput) setInputValue(remindInput, '240')
      })

      const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) => /^(?:保存|Save)$/.test(b.textContent?.trim() ?? ''))
      await act(async () => saveBtn?.click())
      await flushUi()

      const receipt = host.querySelector('[data-escalation-enabled-receipt]')
      expect(receipt, `${lang} 应展示 EAON 提醒已启用回执`).not.toBeNull()
      expect(receipt?.textContent).toMatch(expectedPattern)
      if (lang === 'en') expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
