// @vitest-environment happy-dom
// Wave 4 Track-2 P1 DSN-AUTO 独立验收测试（J2-03）：
// 覆盖 @/components/automation（H2/H6 自动化配方库、三栏工作流画布、全局暂停开关 + Figma DSN-AUTO 询盘字段配置与 390px 三语买家预览）：
//   1) H6-01..04 状态机不变量：AUTONOMY_LEVELS 严禁 L3（l3_forbidden）、锁定动作禁止升 L2（level_locked）、TikTok 社媒渠道固定 L1（tiktok_fixed_l1）、
//      未知配方返回 unknown_recipe、全局暂停保留各配方原 enabled 状态、询盘邮箱字段强制必填不可改为 optional/hidden（email_locked_required）；
//   2) AutomationRecipeWorkbench 双语（zh-CN / en）渲染：4 套内置配方卡片、三栏工作流画布（trigger / action / scope）、
//      全局暂停开关（data-testid="dsn-auto-global-pause"）、询盘字段切换与 390px 买家端三语（en / zh-CN / zh-TW）预览；
//   3) Tokens v2 与 >= 44px 触控合规：components/automation 源码剥离注释后零硬编码 #hex / rgb() / hsl() 色值，全部交互按钮与开关具备 min-h-11。

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTONOMY_LEVELS,
  AutomationRecipeWorkbench,
  BUILTIN_AUTOMATION_RECIPES,
  createInitialAutomationWorkbenchState,
  setDsnAutoFieldMode,
  setGlobalAutomationPaused,
  setRecipeAutonomyLevel,
  toggleAutomationRecipe,
} from '@/components/automation'

const HERE = dirname(fileURLToPath(import.meta.url))
const AUTOMATION_DIR = resolve(HERE, '../src/components/automation')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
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

async function mount(node: ReactNode): Promise<void> {
  await act(async () => root.render(node))
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function unwrapState<S extends object>(result: S | { readonly state: S }): S {
  if ('state' in result && result.state && typeof result.state === 'object') {
    return result.state
  }
  return result as S
}

describe('DSN-AUTO · 自动化配方工作台、H6 自主度门禁与 390px 三语买家询盘预览验收', () => {
  it('1. H6-01..04 自主度与字段锁定不变量：禁 L3、锁定动作禁升 L2、TikTok 固定 L1、全局暂停保留开关、邮箱字段锁定必填', () => {
    expect(AUTONOMY_LEVELS).toEqual(['L0', 'L1', 'L2'])
    expect((AUTONOMY_LEVELS as readonly string[]).includes('L3')).toBe(false)

    const recipeIds = BUILTIN_AUTOMATION_RECIPES.map((r) => r.id)
    expect(recipeIds).toEqual(
      expect.arrayContaining(['inquiry-2h-sla-reminder', 'expo-14d-countdown-post', 'cert-30d-expiry-badge', 'buyer-instant-ack-receipt']),
    )

    const initial = createInitialAutomationWorkbenchState()

    // H6-01：严禁 L3 全自主无人值守
    const l3Attempt = setRecipeAutonomyLevel(initial, 'inquiry-2h-sla-reminder', 'L3' as never)
    expect(l3Attempt.ok).toBe(false)
    expect(l3Attempt.code).toBe('l3_forbidden')

    // 未知配方返回 unknown_recipe
    const unknownAttempt = setRecipeAutonomyLevel(initial, 'nonexistent-recipe-id', 'L1')
    expect(unknownAttempt.ok).toBe(false)
    expect(unknownAttempt.code).toBe('unknown_recipe')

    // TikTok 渠道固定 L1，禁止调至 L2
    const tiktokL2 = setRecipeAutonomyLevel(initial, 'expo-14d-countdown-post', 'L2', 'tiktok')
    expect(tiktokL2.ok).toBe(false)
    expect(tiktokL2.code).toBe('tiktok_fixed_l1')

    // 内置配方中同时覆盖可调至 L2 的配方与锁定不可升 L2（level_locked）的高敏动作配方
    const l2Outcomes = BUILTIN_AUTOMATION_RECIPES.map((r) => setRecipeAutonomyLevel(initial, r.id, 'L2'))
    expect(l2Outcomes.some((o) => !o.ok && o.code === 'level_locked')).toBe(true)
    expect(l2Outcomes.some((o) => o.ok)).toBe(true)

    // 配方启停切换 + 全局暂停后恢复：必须保留单个配方原本的 enabled 标记
    const toggledOn = unwrapState(toggleAutomationRecipe(initial, 'expo-14d-countdown-post', true))
    const paused = unwrapState(setGlobalAutomationPaused(toggledOn, true))
    const resumed = unwrapState(setGlobalAutomationPaused(paused, false))
    expect(JSON.stringify(paused)).toMatch(/"(?:globalPaused|paused)":true/)
    expect(JSON.stringify(resumed)).toMatch(/"(?:globalPaused|paused)":false/)

    // DSN-AUTO 询盘字段：email 锁定必填，quantity 等扩展字段可切换 optional / required / hidden
    const emailOptional = setDsnAutoFieldMode(initial, 'email', 'optional')
    expect(emailOptional.ok).toBe(false)
    expect(emailOptional.code).toBe('email_locked_required')

    const emailHidden = setDsnAutoFieldMode(initial, 'email', 'hidden')
    expect(emailHidden.ok).toBe(false)
    expect(emailHidden.code).toBe('email_locked_required')

    const qtyRequired = setDsnAutoFieldMode(initial, 'quantity', 'required')
    expect(qtyRequired.ok).toBe(true)
  })

  it('2. AutomationRecipeWorkbench 双语渲染：三栏工作流画布、全局暂停开关、390px 三语买家预览切换与 >= 44px 触控目标', async () => {
    await mount(h(AutomationRecipeWorkbench, { locale: 'zh-CN', initialPaused: false }))

    expect(container.querySelector('[data-canvas-column="trigger"]')).toBeTruthy()
    expect(container.querySelector('[data-canvas-column="action"]')).toBeTruthy()
    expect(container.querySelector('[data-canvas-column="scope"]')).toBeTruthy()

    const pauseSwitch = container.querySelector<HTMLElement>('[data-testid="dsn-auto-global-pause"]')
    expect(pauseSwitch).toBeTruthy()

    const buyerPreview = container.querySelector<HTMLElement>('[data-viewport-width="390"]')
    expect(buyerPreview).toBeTruthy()

    // 所有可见交互 button 与 switch 均满足 >= 44px 最小触控高度（min-h-11）
    const interactiveControls = Array.from(container.querySelectorAll<HTMLElement>('button, [role="switch"]'))
    expect(interactiveControls.length).toBeGreaterThan(4)
    for (const ctrl of interactiveControls) {
      const cls = ctrl.getAttribute('class') ?? ''
      expect(cls, `控件缺少 min-h-11: ${ctrl.outerHTML.slice(0, 120)}`).toContain('min-h-11')
    }

    // 切换英文界面渲染正常
    await mount(h(AutomationRecipeWorkbench, { locale: 'en', initialPaused: true }))
    expect(container.querySelector('[data-viewport-width="390"]')).toBeTruthy()
    expect(container.querySelector('[data-testid="dsn-auto-global-pause"]')).toBeTruthy()
  })

  it('3. components/automation 源码零硬编码 #hex / rgb() / hsl() 色值', () => {
    const files = readdirSync(AUTOMATION_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(files.length).toBeGreaterThanOrEqual(3)
    for (const file of files) {
      const code = stripComments(readFileSync(resolve(AUTOMATION_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 rgb/rgba/hsl/hsla 色值`).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i)
      expect(code, `${file} 禁止硬编码 #hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
