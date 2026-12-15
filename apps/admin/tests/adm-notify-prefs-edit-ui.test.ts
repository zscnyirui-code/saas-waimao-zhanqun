// @vitest-environment happy-dom
// ADM-NOTIFY-PREFS-EDIT-UI（UI-DX-07，P1）独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. 14 个通知事件全部来自 @platform/core NOTIFIABLE_EVENTS，中英双语字典键集对称且无硬编码色值/内部代号；
// 2. 免打扰编辑器：0-23 起止小时、跨夜显示“次日/Next day”、startHour===endHour 前端校验拦截（零 POST + 报错 + 聚焦）、保存 POST + 回读 effective 回执、清除免打扰（startHour:null,endHour:null）、失败保稿 + role="alert"；
// 3. 14 事件渠道矩阵：选中事件读取 effective 生效渠道，诚实标注按事件渠道保存待接入（不假保存）与 R2 渠道（WhatsApp）未开放；未保存草稿触发 beforeunload 守卫。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOTIFIABLE_EVENTS } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import { act, type ComponentType, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const settingsDir = join(here, '../src/app/settings')

interface NotifyPrefsEditorModule {
  NOTIFY_PREF_EVENTS: readonly string[]
  validateQuietHoursDraft: (startHour: number, endHour: number) => { ok: true; overnight: boolean } | { ok: false; reason: 'same_hour' | 'out_of_range' }
  formatHourClock: (hour: number) => string
  NotifyPrefsEditor: ComponentType<{ locale: EnabledAdminLocale }>
}

async function loadEditorModule(): Promise<NotifyPrefsEditorModule> {
  return (await import(/* @vite-ignore */ join(settingsDir, 'notify-prefs-editor.tsx'))) as NotifyPrefsEditorModule
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLSelectElement value setter')
  setter.call(select, value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-NOTIFY-PREFS-EDIT-UI · 文件结构、14 事件目录与双语字典卫生', () => {
  it('编辑器、双语字典存在，无硬编码 hex 色值，14 事件均来自 NOTIFIABLE_EVENTS，inquiry-preferences 已轻量挂载', async () => {
    for (const rel of ['notify-prefs-editor.tsx', 'messages/notify-prefs.zh-CN.json', 'messages/notify-prefs.en.json']) {
      expect(existsSync(join(settingsDir, rel)), `缺少 ${rel}`).toBe(true)
    }

    const editorSrc = readFileSync(join(settingsDir, 'notify-prefs-editor.tsx'), 'utf8')
    expect(editorSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)

    const inquiryPrefsSrc = readFileSync(join(settingsDir, 'inquiry-preferences.tsx'), 'utf8')
    expect(inquiryPrefsSrc).toContain('NotifyPrefsEditor')

    const zh = JSON.parse(readFileSync(join(settingsDir, 'messages/notify-prefs.zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(settingsDir, 'messages/notify-prefs.en.json'), 'utf8')) as Record<string, unknown>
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
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), `zh:${k}`).not.toBe('')
      expect(v, `zh:${k}`).not.toMatch(/UI-DX-07|原型|模拟|prototype/i)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k}`).not.toMatch(/UI-DX-07|prototype/i)
    }

    const { NOTIFY_PREF_EVENTS, validateQuietHoursDraft, formatHourClock } = await loadEditorModule()
    expect(NOTIFY_PREF_EVENTS).toHaveLength(14)
    expect(new Set(NOTIFY_PREF_EVENTS).size).toBe(14)
    for (const event of NOTIFY_PREF_EVENTS) {
      expect(NOTIFIABLE_EVENTS, `${event} 应属于 NOTIFIABLE_EVENTS`).toContain(event)
    }

    expect(validateQuietHoursDraft(22, 7)).toEqual({ ok: true, overnight: true })
    expect(validateQuietHoursDraft(9, 18)).toEqual({ ok: true, overnight: false })
    expect(validateQuietHoursDraft(10, 10)).toEqual({ ok: false, reason: 'same_hour' })
    expect(validateQuietHoursDraft(-1, 7)).toEqual({ ok: false, reason: 'out_of_range' })
    expect(validateQuietHoursDraft(22, 24)).toEqual({ ok: false, reason: 'out_of_range' })
    expect(formatHourClock(0)).toBe('00:00')
    expect(formatHourClock(23)).toBe('23:00')
  })
})

describe('ADM-NOTIFY-PREFS-EDIT-UI · 免打扰编辑、清除、失败保稿与 14 事件渠道矩阵', () => {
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

  it.each(['zh-CN', 'en'] as const)('NotifyPrefsEditor (%s)：跨夜提示、同小时拦截、保存并回读 effective、清除与失败保稿', async (locale) => {
    const { NotifyPrefsEditor } = await loadEditorModule()

    await act(async () => {
      root.render(h(StrictMode, null, h(NotifyPrefsEditor, { locale })))
    })

    // 14 个事件按钮全部就位，控件均 min-h-11
    const eventButtons = host.querySelectorAll<HTMLButtonElement>('button[data-notify-event]')
    expect(eventButtons).toHaveLength(14)
    for (const control of host.querySelectorAll<HTMLElement>('button, select')) {
      expect(control.className, control.textContent ?? '').toContain('min-h-11')
    }
    if (locale === 'en') {
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }

    const startSelect = host.querySelector<HTMLSelectElement>('#notify-quiet-start')
    const endSelect = host.querySelector<HTMLSelectElement>('#notify-quiet-end')
    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-quiet-hours"]')
    const clearBtn = host.querySelector<HTMLButtonElement>('button[data-action="clear-quiet-hours"]')
    const channelSaveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-event-channels"]')
    expect(startSelect).not.toBeNull()
    expect(endSelect).not.toBeNull()
    expect(saveBtn).not.toBeNull()
    expect(clearBtn).not.toBeNull()
    expect(channelSaveBtn?.disabled).toBe(true)
    if (!startSelect || !endSelect || !saveBtn || !clearBtn) return

    // 1) startHour === endHour 前端校验拦截（零 POST + role="alert" + 聚焦）
    await act(async () => {
      setSelectValue(startSelect, '10')
      setSelectValue(endSelect, '10')
    })
    await act(async () => saveBtn.click())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(endSelect.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(endSelect)
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()

    // 2) 设置跨夜 22 -> 7 显示“次日/Next day”并激活 beforeunload 未保存守卫
    await act(async () => {
      setSelectValue(startSelect, '22')
      setSelectValue(endSelect, '7')
    })
    expect(host.textContent).toMatch(locale === 'en' ? /Next day/i : /次日/)

    const unloadEvent = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadEvent)
    expect(unloadEvent.defaultPrevented).toBe(true)

    // 3) 保存成功 -> POST /api/notifications/quiet-hours + 回读 GET effective -> 展示回执并清除 dirty
    fetchMock.mockResolvedValueOnce(Response.json({ startHour: 22, endHour: 7 }, { status: 200 })).mockResolvedValueOnce(
      Response.json({
        preference: {
          channels: ['IN_APP', 'EMAIL'],
          digest: true,
          quietStartMinute: 1320,
          quietEndMinute: 420,
          timeZone: 'Asia/Shanghai',
        },
      }),
    )

    await act(async () => saveBtn.click())
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/notifications/quiet-hours')
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST')
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ startHour: 22, endHour: 7 })
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/notifications/preferences/effective?eventType=')

    expect(host.textContent).toContain('22:00')
    expect(host.textContent).toContain('07:00')
    expect(host.textContent).toContain('Asia/Shanghai')
    expect(host.querySelector('[role="status"]')?.textContent?.trim()).toBeTruthy()

    const unloadAfterSave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadAfterSave)
    expect(unloadAfterSave.defaultPrevented).toBe(false)

    // 4) 清除免打扰 -> POST { startHour: null, endHour: null } + 回读 effective
    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce(Response.json({ startHour: null, endHour: null }, { status: 200 })).mockResolvedValueOnce(
      Response.json({
        preference: {
          channels: ['IN_APP'],
          digest: false,
          quietStartMinute: null,
          quietEndMinute: null,
          timeZone: 'Asia/Shanghai',
        },
      }),
    )

    await act(async () => clearBtn.click())
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ startHour: null, endHour: null })
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/notifications/preferences/effective?eventType=')

    // 5) 保存失败（500）：保留草稿输入 + 展示 role="alert"
    fetchMock.mockClear()
    await act(async () => {
      setSelectValue(startSelect, '23')
      setSelectValue(endSelect, '6')
    })
    fetchMock.mockResolvedValueOnce(Response.json({ code: 'external_unavailable' }, { status: 503 }))
    await act(async () => saveBtn.click())
    await flushMicrotasks()

    expect(startSelect.value).toBe('23')
    expect(endSelect.value).toBe('6')
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()

    // 6) 点击切换事件读取对应 eventType 的 effective，且 R2 渠道（WhatsApp）标记未开放
    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce(
      Response.json({
        preference: {
          channels: ['IN_APP', 'WEB_PUSH'],
          digest: false,
          quietStartMinute: null,
          quietEndMinute: null,
          timeZone: 'Asia/Kuala_Lumpur',
        },
      }),
    )
    const secondEventBtn = host.querySelector<HTMLButtonElement>('button[data-notify-event="payment.disputed"]')
    expect(secondEventBtn).not.toBeNull()
    if (secondEventBtn) {
      await act(async () => secondEventBtn.click())
      await flushMicrotasks()
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/notifications/preferences/effective?eventType=payment.disputed')
    expect(host.textContent).toContain('WhatsApp')
    expect(host.textContent).toContain('Asia/Kuala_Lumpur')
  })
})
