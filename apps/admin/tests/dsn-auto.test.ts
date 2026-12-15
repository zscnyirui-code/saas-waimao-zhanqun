// @vitest-environment happy-dom
// DSN-AUTO 独立验收锁测（J2-03 先写测试并锁定，后写实现）：
// 1. A6 自动化配方库与三栏流程画布：渲染 3 张外贸核心配方卡片（新询盘超时未回提醒、展会倒计时社媒草稿、证书到期徽章预警），
//    切换配方与调整阈值参数时「触发条件 → 执行动作 → 授权与安全范围」三栏画布实时联动，支持 role="switch" 启停并与顶部
//    AutomationKillSwitchCard（GALL / GKEEP / GALLOFF）一键全停/恢复协同联动；
// 2. A7 询盘表单字段设计器与 390px 手机实时预览：支持采购数量、计量单位、目标单价、目的港、买家类型 5 项外贸字段显隐、必填与排序，
//    核心字段（姓名、邮箱、询盘内容）锁定必选不可关闭，右侧 390px 手机预览框实时同步字段顺序、必填星号、买家类型四档选项与中英双语预览；
// 3. Tokens v2 零硬编码色值、>=44px 触控目标（min-h-11）、双语字典键集对称、英文零中文且零内部研发编号外泄。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')
const workbenchPath = '../src/app/automation/automation-workbench.tsx'
const designerPath = '../src/app/automation/inquiry-form-designer.tsx'

interface WorkbenchModule {
  readonly AutomationKillSwitchCardWorkbench: ComponentType<{
    readonly locale: string
  }>
}

interface DesignerModule {
  readonly InquiryFormDesigner: ComponentType<{
    readonly locale: string
  }>
}

async function loadWorkbench(): Promise<WorkbenchModule> {
  return (await import(workbenchPath)) as WorkbenchModule
}

async function loadDesigner(): Promise<DesignerModule> {
  return (await import(designerPath)) as DesignerModule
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

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

describe('DSN-AUTO：自动化配方库、三栏流程画布与询价表单字段设计器', () => {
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

  it('源码规范、Tokens v2 与双语卫生：零硬编码色值、双语键集 100% 对齐、英文零中文且无内部编号外泄', () => {
    const sourceFiles = [
      'src/app/automation/page.tsx',
      'src/app/automation/automation-kill-switch.tsx',
      'src/app/automation/automation-workbench.tsx',
      'src/app/automation/automation-recipe-canvas.tsx',
      'src/app/automation/inquiry-form-designer.tsx',
    ] as const

    for (const rel of sourceFiles) {
      const src = readFileSync(resolve(adminRoot, rel), 'utf8')
      expect(src, `${rel} 不得硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 不得硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }

    const pageSrc = readFileSync(resolve(adminRoot, 'src/app/automation/page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('AutomationKillSwitchCard')

    const zhMsg = JSON.parse(readFileSync(resolve(adminRoot, 'src/app/automation/messages/zh-CN.json'), 'utf8')) as unknown
    const enMsg = JSON.parse(readFileSync(resolve(adminRoot, 'src/app/automation/messages/en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhMsg)
    const enFlat = flattenStrings(enMsg)

    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const forbiddenCodes = /\b(?:DSN-AUTO|FRZ09|GALLOFF|GKEEP|H2-\d+|H6-\d+|D1-\d+|A3-\d+|B2-\d+|C9-\d+|L09|L12)\b|Prototype only|本地预览模拟|就绪（模拟）/i
    for (const [k, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN:${k}`).not.toBe('')
      expect(val, `zh-CN:${k} 不得外泄内部编号或调试口吻`).not.toMatch(forbiddenCodes)
    }
    for (const [k, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${k}`).not.toBe('')
      expect(val, `en:${k} 英文文案不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en:${k} 不得外泄内部编号或调试口吻`).not.toMatch(forbiddenCodes)
    }
  })

  for (const lang of ['zh-CN', 'en'] as const) {
    const isEn = lang === 'en'

    it(`${lang} · A6 配方库与三栏流程画布：3 张配方切换、阈值参数实时联动、role="switch" 启停及 Kill Switch 全局暂停联动`, async () => {
      const { AutomationKillSwitchCardWorkbench } = await loadWorkbench()

      await act(async () => {
        root.render(h(AutomationKillSwitchCardWorkbench, { locale: lang }))
      })
      await flushUi()

      if (isEn) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      expect(fetchSpy).not.toHaveBeenCalled()

      // 1. 渲染 3 张外贸核心配方卡片并校验默认选中新询盘超时提醒
      const inquiryCard = host.querySelector<HTMLElement>('[data-recipe-card="inquirySla"]')
      const expoCard = host.querySelector<HTMLElement>('[data-recipe-card="expoCountdown"]')
      const certCard = host.querySelector<HTMLElement>('[data-recipe-card="certExpiry"]')
      expect(inquiryCard).not.toBeNull()
      expect(expoCard).not.toBeNull()
      expect(certCard).not.toBeNull()
      expect(inquiryCard?.getAttribute('data-recipe-selected')).toBe('true')

      const canvas = host.querySelector<HTMLElement>('[data-flow-canvas]')
      expect(canvas).not.toBeNull()
      expect(canvas?.getAttribute('data-canvas-recipe')).toBe('inquirySla')

      const triggerCol = canvas?.querySelector<HTMLElement>('[data-flow-column="trigger"]')
      const actionCol = canvas?.querySelector<HTMLElement>('[data-flow-column="action"]')
      const scopeCol = canvas?.querySelector<HTMLElement>('[data-flow-column="scope"]')
      expect(triggerCol).not.toBeNull()
      expect(actionCol).not.toBeNull()
      expect(scopeCol).not.toBeNull()
      expect(triggerCol?.textContent).toContain('2')

      // 2. 调整触发条件阈值参数（2h -> 4h），画布触发栏与卡片同步更新
      const thresholdSelect = canvas?.querySelector<HTMLSelectElement>('[data-canvas-threshold-select]')
      expect(thresholdSelect).not.toBeNull()
      expect(thresholdSelect?.className).toContain('min-h-11')
      await act(async () => {
        if (thresholdSelect) setSelectValue(thresholdSelect, '4')
      })
      await flushUi()
      expect(triggerCol?.textContent).toContain('4')
      expect(inquiryCard?.textContent).toContain('4')

      // 3. 切换选中「展会前 14 天倒计时草稿」与「证书到期前 30 天预警」，三栏流程画布同步展示对应节点与安全边界
      const selectExpoBtn = host.querySelector<HTMLButtonElement>('[data-recipe-select="expoCountdown"]')
      expect(selectExpoBtn?.className).toContain('min-h-11')
      await act(async () => selectExpoBtn?.click())
      await flushUi()
      expect(canvas?.getAttribute('data-canvas-recipe')).toBe('expoCountdown')
      expect(triggerCol?.textContent).toContain('14')
      expect(scopeCol?.textContent).toMatch(isEn ? /approval|review/i : /人工|确认|审核/)

      const selectCertBtn = host.querySelector<HTMLButtonElement>('[data-recipe-select="certExpiry"]')
      await act(async () => selectCertBtn?.click())
      await flushUi()
      expect(canvas?.getAttribute('data-canvas-recipe')).toBe('certExpiry')
      expect(triggerCol?.textContent).toContain('30')

      // 4. 切换配方启用开关（role="switch"），状态即时生效且具备无障碍名称
      const certSwitch = host.querySelector<HTMLButtonElement>('button[role="switch"][data-recipe-toggle="certExpiry"]')
      expect(certSwitch).not.toBeNull()
      expect(certSwitch?.getAttribute('aria-label') || certSwitch?.textContent).toBeTruthy()
      expect(certSwitch?.getAttribute('aria-checked')).toBe('true')

      await act(async () => certSwitch?.click())
      await flushUi()
      expect(certSwitch?.getAttribute('aria-checked')).toBe('false')
      expect(certCard?.getAttribute('data-recipe-status')).toBe('disabled')

      await act(async () => certSwitch?.click())
      await flushUi()
      expect(certSwitch?.getAttribute('aria-checked')).toBe('true')
      expect(certCard?.getAttribute('data-recipe-status')).toBe('active')

      // 5. 触发顶部 Kill Switch 一键暂停全部自动化（GALL -> GALLOFF），配方库联动进入全局暂停态，恢复后还原
      const openKillBtn = host.querySelector<HTMLButtonElement>('[data-kill-switch-action="open-confirm"]')
      await act(async () => openKillBtn?.click())
      await flushUi()

      const phraseInput = host.querySelector<HTMLInputElement>('[data-kill-switch-phrase]')
      const confirmPauseBtn = host.querySelector<HTMLButtonElement>('[data-kill-switch-action="confirm-pause"]')
      await act(async () => {
        if (phraseInput) setInputValue(phraseInput, isEn ? 'PAUSE' : '暂停')
      })
      await act(async () => confirmPauseBtn?.click())
      await flushUi()

      const recipesRoot = host.querySelector<HTMLElement>('[data-automation-recipes]')
      expect(recipesRoot?.getAttribute('data-global-paused')).toBe('true')
      expect(inquiryCard?.getAttribute('data-recipe-status')).toBe('paused_global')
      expect(certCard?.getAttribute('data-recipe-status')).toBe('paused_global')
      expect(certSwitch?.disabled).toBe(true)

      const resumeBtn = host.querySelector<HTMLButtonElement>('[data-kill-switch-action="resume"]')
      await act(async () => resumeBtn?.click())
      await flushUi()

      expect(recipesRoot?.getAttribute('data-global-paused')).toBe('false')
      expect(inquiryCard?.getAttribute('data-recipe-status')).toBe('active')
      expect(certSwitch?.disabled).toBe(false)
      if (isEn) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it(`${lang} · A7 询盘表单字段设计器与 390px 手机预览：固定必填项锁定、5 项自选字段显隐/必填/排序及双语标签预览实时同步`, async () => {
      const { InquiryFormDesigner } = await loadDesigner()

      await act(async () => {
        root.render(h(InquiryFormDesigner, { locale: lang }))
      })
      await flushUi()

      if (isEn) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      const previewFrame = host.querySelector<HTMLElement>('[data-mobile-preview-frame]')
      expect(previewFrame).not.toBeNull()
      expect(previewFrame?.getAttribute('data-preview-width')).toBe('390')
      expect(previewFrame?.className).toContain('max-w-[390px]')
      expect(previewFrame?.getAttribute('lang')).toBe(lang)

      // 1. 固定核心字段（姓名、邮箱、询盘内容）保持必选锁定不可关闭
      for (const lockedKey of ['fullName', 'email', 'message'] as const) {
        const row = host.querySelector<HTMLElement>(`[data-designer-field="${lockedKey}"]`)
        expect(row?.getAttribute('data-field-locked')).toBe('true')
        const visToggle = host.querySelector<HTMLButtonElement>(`[data-field-visible-toggle="${lockedKey}"]`)
        const reqToggle = host.querySelector<HTMLButtonElement>(`[data-field-required-toggle="${lockedKey}"]`)
        expect(visToggle?.disabled).toBe(true)
        expect(visToggle?.getAttribute('aria-checked')).toBe('true')
        expect(reqToggle?.disabled).toBe(true)
        expect(reqToggle?.getAttribute('aria-checked')).toBe('true')
        expect(previewFrame?.querySelector(`[data-preview-field="${lockedKey}"]`)).not.toBeNull()
        expect(previewFrame?.querySelector(`[data-preview-required-mark="${lockedKey}"]`)).not.toBeNull()
      }

      // 2. 切换可选字段（targetPrice 启用并设为必填；unit 隐藏）实时同步到 390px 手机预览
      expect(previewFrame?.querySelector('[data-preview-field="targetPrice"]')).toBeNull()
      const targetVisBtn = host.querySelector<HTMLButtonElement>('[data-field-visible-toggle="targetPrice"]')
      const targetReqBtn = host.querySelector<HTMLButtonElement>('[data-field-required-toggle="targetPrice"]')
      expect(targetReqBtn?.disabled).toBe(true)

      await act(async () => targetVisBtn?.click())
      await flushUi()
      expect(previewFrame?.querySelector('[data-preview-field="targetPrice"]')).not.toBeNull()
      expect(targetReqBtn?.disabled).toBe(false)
      expect(previewFrame?.querySelector('[data-preview-required-mark="targetPrice"]')).toBeNull()

      await act(async () => targetReqBtn?.click())
      await flushUi()
      expect(targetReqBtn?.getAttribute('aria-checked')).toBe('true')
      expect(previewFrame?.querySelector('[data-preview-required-mark="targetPrice"]')).not.toBeNull()
      const targetInput = previewFrame?.querySelector<HTMLInputElement>('[data-preview-field="targetPrice"] input')
      expect(targetInput?.required).toBe(true)

      const unitVisBtn = host.querySelector<HTMLButtonElement>('[data-field-visible-toggle="unit"]')
      await act(async () => unitVisBtn?.click())
      await flushUi()
      expect(previewFrame?.querySelector('[data-preview-field="unit"]')).toBeNull()

      // 3. 买家类型四档选项（分销商/品牌方/零售商/工程项目）完整展示，且字段顺序上移后手机预览同步重排
      const buyerRadios = previewFrame?.querySelectorAll<HTMLInputElement>('[data-preview-field="buyerType"] input[type="radio"]')
      expect(buyerRadios?.length).toBe(4)

      const getPreviewOrder = () =>
        Array.from(previewFrame?.querySelectorAll<HTMLElement>('[data-preview-field]') ?? []).map((el) => el.getAttribute('data-preview-field'))

      expect(getPreviewOrder()).toEqual(['fullName', 'email', 'quantity', 'targetPrice', 'destinationPort', 'buyerType', 'message'])

      const moveBuyerUpBtn = host.querySelector<HTMLButtonElement>('[data-field-move-up="buyerType"]')
      expect(moveBuyerUpBtn?.className).toContain('min-h-11')
      await act(async () => moveBuyerUpBtn?.click())
      await flushUi()

      expect(getPreviewOrder()).toEqual(['fullName', 'email', 'quantity', 'targetPrice', 'buyerType', 'destinationPort', 'message'])

      // 4. 切换双语标签预览（zh-CN <-> en），手机预览框 lang 属性与买家端标签即时切换
      const altLang = isEn ? 'zh-CN' : 'en'
      const switchLangBtn = host.querySelector<HTMLButtonElement>(`[data-preview-lang="${altLang}"]`)
      expect(switchLangBtn?.className).toContain('min-h-11')
      await act(async () => switchLangBtn?.click())
      await flushUi()

      expect(previewFrame?.getAttribute('lang')).toBe(altLang)
      if (altLang === 'en') {
        expect(previewFrame?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
        expect(previewFrame?.textContent).toMatch(/Buyer Type/i)
      } else {
        expect(previewFrame?.textContent).toMatch(/买家类型/)
      }
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  }
})
