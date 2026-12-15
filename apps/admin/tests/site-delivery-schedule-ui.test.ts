// @vitest-environment happy-dom
// SITE-DELIVERY-SCHEDULE-UI 独立验收测试（J2-03 先锁后测）：
// 在保留现有 /site/releases 真实发布、质检报告与回滚接口的前提下，
// 验证 D08 定时发布排期工作台的纯逻辑校验（5 分钟至 30 天、IANA 时区、过去时间拦截）与
// UI 交互（错误聚焦、诚实标注本地预览/待接调度接口、取消排期、双语无残留、零额外请求、44px 触控目标）。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteReleasesConsole, type SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')
const scheduleHelperPath = '../src/app/site/releases/release-schedule.ts'

interface ScheduleHelpersModule {
  readonly COMMON_SCHEDULE_TIMEZONES: readonly string[]
  readonly DEFAULT_SCHEDULE_TIMEZONE: string
  readonly isValidIanaTimeZone: (tz: string) => boolean
  readonly validateScheduledWindow: (input: { date: string; time: string; timeZone: string; nowMs?: number }) =>
    | { readonly ok: true; readonly scheduledAtIso: string; readonly timeZone: string; readonly dstAdjusted: boolean }
    | {
        readonly ok: false
        readonly reasonCode: 'empty_date' | 'empty_time' | 'invalid_datetime' | 'invalid_timezone' | 'past_or_too_soon' | 'too_far'
        readonly field: 'date' | 'time' | 'timeZone'
      }
}

async function loadScheduleHelpers(): Promise<ScheduleHelpersModule> {
  return (await import(scheduleHelperPath)) as ScheduleHelpersModule
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function formatFutureDateParts(daysAhead: number): { date: string; time: string } {
  const future = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000)
  const y = future.getUTCFullYear()
  const m = String(future.getUTCMonth() + 1).padStart(2, '0')
  const d = String(future.getUTCDate()).padStart(2, '0')
  return { date: `${y}-${m}-${d}`, time: '10:30' }
}

function formatPastDateParts(daysAgo: number): { date: string; time: string } {
  const past = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
  const y = past.getUTCFullYear()
  const m = String(past.getUTCMonth() + 1).padStart(2, '0')
  const d = String(past.getUTCDate()).padStart(2, '0')
  return { date: `${y}-${m}-${d}`, time: '09:00' }
}

const sampleSnapshot: SiteReleasesSnapshotView = {
  site: {
    id: '2d000000-0000-4000-8000-000000000010',
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    currentReleaseId: '2d000000-0000-4000-8000-000000000002',
    draftPageCount: 3,
  },
  releases: [
    {
      id: '2d000000-0000-4000-8000-000000000002',
      version: 2,
      status: 'LIVE',
      qaStatus: 'PASSED',
      blockingCount: 0,
      warningCount: 0,
      rollbackOfId: null,
      rollbackOfVersion: null,
      publishedAt: '2026-12-14T08:00:00.000Z',
      createdAt: '2026-12-14T08:00:00.000Z',
    },
    {
      id: '2d000000-0000-4000-8000-000000000001',
      version: 1,
      status: 'SUPERSEDED',
      qaStatus: 'PASSED',
      blockingCount: 0,
      warningCount: 0,
      rollbackOfId: null,
      rollbackOfVersion: null,
      publishedAt: '2026-12-13T08:00:00.000Z',
      createdAt: '2026-12-13T08:00:00.000Z',
    },
  ],
}

describe('SITE-DELIVERY-SCHEDULE-UI：D08 定时发布排期纯逻辑与交互验收', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected network call'))
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('release-schedule.ts 无 use client 指令，准确校验 5 分钟至 30 天窗口、非法日期与 IANA 时区换算', async () => {
    const src = readFileSync(resolve(adminRoot, 'src/app/site/releases/release-schedule.ts'), 'utf8').trimStart()
    expect(src.startsWith("'use client'") || src.startsWith('"use client"')).toBe(false)

    const mod = await loadScheduleHelpers()
    expect(mod.COMMON_SCHEDULE_TIMEZONES).toContain('UTC')
    expect(mod.COMMON_SCHEDULE_TIMEZONES).toContain('Asia/Shanghai')
    expect(mod.COMMON_SCHEDULE_TIMEZONES).toContain('Asia/Kuala_Lumpur')
    expect(mod.isValidIanaTimeZone('Asia/Shanghai')).toBe(true)
    expect(mod.isValidIanaTimeZone('America/New_York')).toBe(true)
    expect(mod.isValidIanaTimeZone('Mars/Olympus')).toBe(false)

    const nowMs = Date.parse('2026-12-15T04:00:00.000Z')
    expect(mod.validateScheduledWindow({ date: '', time: '10:00', timeZone: 'UTC', nowMs })).toEqual({
      ok: false,
      reasonCode: 'empty_date',
      field: 'date',
    })
    expect(mod.validateScheduledWindow({ date: '2026-12-16', time: '', timeZone: 'UTC', nowMs })).toEqual({
      ok: false,
      reasonCode: 'empty_time',
      field: 'time',
    })
    expect(mod.validateScheduledWindow({ date: '2026-02-30', time: '10:00', timeZone: 'UTC', nowMs })).toEqual({
      ok: false,
      reasonCode: 'invalid_datetime',
      field: 'date',
    })
    expect(mod.validateScheduledWindow({ date: '2026-12-16', time: '10:00', timeZone: 'Invalid/Zone', nowMs })).toEqual({
      ok: false,
      reasonCode: 'invalid_timezone',
      field: 'timeZone',
    })
    // 过去时间与 5 分钟内均应拦截
    expect(mod.validateScheduledWindow({ date: '2026-12-14', time: '10:00', timeZone: 'UTC', nowMs })).toEqual({
      ok: false,
      reasonCode: 'past_or_too_soon',
      field: 'date',
    })
    expect(mod.validateScheduledWindow({ date: '2026-12-15', time: '04:03', timeZone: 'UTC', nowMs })).toEqual({
      ok: false,
      reasonCode: 'past_or_too_soon',
      field: 'time',
    })
    // 超过 30 天拦截
    expect(mod.validateScheduledWindow({ date: '2027-02-01', time: '10:00', timeZone: 'UTC', nowMs })).toEqual({
      ok: false,
      reasonCode: 'too_far',
      field: 'date',
    })
    // 明确 IANA 时区（Asia/Shanghai = UTC+8）：2026-12-16 14:30 -> 2026-12-16T06:30:00.000Z
    const valid = mod.validateScheduledWindow({ date: '2026-12-16', time: '14:30', timeZone: 'Asia/Shanghai', nowMs })
    expect(valid).toEqual({
      ok: true,
      scheduledAtIso: '2026-12-16T06:30:00.000Z',
      timeZone: 'Asia/Shanghai',
      dstAdjusted: false,
    })
  })

  for (const lang of ['zh-CN', 'en'] as const) {
    const en = lang === 'en'

    it(`${lang}：排期表单支持过去时间校验与错误聚焦、诚实本地预览、取消排期，且不破坏既有发布/回滚且零额外请求`, async () => {
      await act(async () => {
        root.render(h(SiteReleasesConsole, { locale: lang, initialSnapshot: sampleSnapshot }))
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      const panel = host.querySelector<HTMLElement>('[data-release-schedule-panel]')
      expect(panel).not.toBeNull()
      if (!panel) throw new Error('Missing schedule panel')

      // 诚实标注本地排期预览/待接调度接口，且不伪造服务端已排期
      expect(panel.textContent).toMatch(en ? /local preview|pending/i : /本地排期预览|待接/)
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

      const form = panel.querySelector<HTMLFormElement>('form')
      const dateInput = panel.querySelector<HTMLInputElement>('input[name="scheduleDate"]')
      const timeInput = panel.querySelector<HTMLInputElement>('input[name="scheduleTime"]')
      const tzSelect = panel.querySelector<HTMLSelectElement>('select[name="scheduleTimeZone"]')
      const noteInput = panel.querySelector<HTMLInputElement>('input[name="scheduleNote"]')
      const submitBtn = panel.querySelector<HTMLButtonElement>('[data-schedule-action="submit"]')
      expect(form && dateInput && timeInput && tzSelect && noteInput && submitBtn).toBeTruthy()
      if (!form || !dateInput || !timeInput || !tzSelect || !noteInput || !submitBtn) throw new Error('Missing schedule controls')

      // 全部控件 >= 44px 触控高度
      for (const ctrl of [dateInput, timeInput, tzSelect, noteInput, submitBtn]) {
        expect(ctrl.className).toContain('min-h-11')
      }

      // 1. 空日期提交：显示 role="alert"、aria-invalid="true" 并自动聚焦日期输入框
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(dateInput.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(dateInput)
      expect(panel.querySelector('[role="alert"]')?.textContent).toBeTruthy()

      // 2. 填过去日期提交：拦截过去时间并聚焦错误输入框
      const past = formatPastDateParts(2)
      await act(async () => {
        setInputValue(dateInput, past.date)
        setInputValue(timeInput, past.time)
        setInputValue(tzSelect, 'UTC')
      })
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(dateInput.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(dateInput)
      expect(panel.querySelector('[role="alert"]')?.textContent).toMatch(en ? /5 minutes|future/i : /5 分钟|晚于/)

      // 3. 填合法未来时间 + IANA 时区 + 说明：登记本地排期预览（零网络请求），显示时区与 UTC 基准时间
      const future = formatFutureDateParts(3)
      await act(async () => {
        setInputValue(dateInput, future.date)
        setInputValue(timeInput, future.time)
        setInputValue(tzSelect, 'Asia/Kuala_Lumpur')
        setInputValue(noteInput, 'Spring lighting launch')
      })
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(panel.querySelector('[role="alert"]')).toBeNull()
      expect(panel.querySelector('[data-schedule-preview]')).not.toBeNull()
      expect(panel.textContent).toContain('Asia/Kuala_Lumpur')
      expect(panel.textContent).toContain('Spring lighting launch')
      expect(panel.querySelector('[role="status"]')?.textContent).toMatch(en ? /local|pending/i : /本地|待接/)
      expect(fetchSpy).not.toHaveBeenCalled()

      // 4. 取消排期：清空预览并回到可编辑状态
      const cancelBtn = panel.querySelector<HTMLButtonElement>('[data-schedule-action="cancel"]')
      expect(cancelBtn).not.toBeNull()
      expect(cancelBtn?.className).toContain('min-h-11')
      await act(async () => {
        cancelBtn?.click()
      })
      expect(panel.querySelector('[data-schedule-preview]')).toBeNull()
      expect(panel.querySelector('[role="status"]')?.textContent).toMatch(en ? /cancel/i : /取消/)
      expect(fetchSpy).not.toHaveBeenCalled()

      // 5. 既有真实控制台动作（立即发布、刷新、查看质检、回滚）仍完整存在且互不干扰
      expect(host.querySelector('[data-release-action="refresh"]')).not.toBeNull()
      expect(host.querySelector('[data-release-action="publish"]')).not.toBeNull()
      expect(host.querySelector('[data-release-action="rollback"][data-release-id="2d000000-0000-4000-8000-000000000001"]')).not.toBeNull()
      expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v2')
      if (en) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })
  }

  it('源码合规：零硬编码色值、零内部调试/画板代号文案泄露', () => {
    const consoleSrc = readFileSync(resolve(adminRoot, 'src/app/site/releases/site-releases-console.tsx'), 'utf8')
    const helperSrc = readFileSync(resolve(adminRoot, 'src/app/site/releases/release-schedule.ts'), 'utf8')
    for (const [name, src] of [
      ['site-releases-console.tsx', consoleSrc],
      ['release-schedule.ts', helperSrc],
    ] as const) {
      expect(src, `${name} 不含硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 不含硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${name} 不含禁用自证口吻`).not.toMatch(/本地预览模拟|就绪（模拟）|不展示写死假数/)
    }
  })
})
