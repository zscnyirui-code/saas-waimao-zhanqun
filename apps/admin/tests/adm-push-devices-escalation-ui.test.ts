// @vitest-environment happy-dom
// ADM-PUSH-DEVICES-ESCALATION-UI（UI-MB-09 + UI-DK-26 / P1 · J2-03 测试先行与一次锁定）：
// 1. 路由完整性与卫生守卫：/settings/notifications 下 page.tsx、loading.tsx、error.tsx、notifications-model.ts、
//    notifications-workbench.tsx、push-devices-panel.tsx、escalation-routing-panel.tsx、quiet-hours-panel.tsx、
//    messages.zh-CN.json、messages.en.json 齐全；RSC 纯函数边界合规；Tokens v2 零硬编码 hex 与零非语义色板；
//    中英双语字典键严格对称、英文零中文残留、可见文案与 DOM 零内部代号及零原始 UUID / 会话 ID 泄漏；
// 2. 推送设备管理（UI-MB-09）：直连 GET /api/notifications/push-devices（支持游标分页 ?after=<uuid>），展示平台归类、
//    最近活跃记录、浏览器推送权限状态、权限被拒恢复指引与 iOS 添加到主屏幕分步引导；停用设备必须经 <ConfirmDialog>
//    二次确认后才发 DELETE /api/notifications/push-devices/[deviceId] 并回读列表；Web Push / VAPID / 移动推送通道未配置时
//    诚实降级提示，绝不伪造“已订阅”或“已送达”；
// 3. 询盘升级路由与合并生效偏好（UI-DK-26）：直连 GET/POST /api/notifications/inquiry-escalation（严格校验 1..1440 / 1..10080
//    整数及升级阈值不早于未读提醒阈值，非法输入零 POST、设 aria-invalid + aria-describedby、聚焦首错控件并播报 role="alert"），
//    支持升级接收角色与键盘可达的回退渠道优先级调整（诚实标注规则写接口待接入边界），并直连
//    GET /api/notifications/preferences/effective?eventType=... 展示合并生效渠道、摘要、免打扰与账号时区；
// 4. 免打扰时段（UI-DK-26）：直连 POST /api/notifications/quiet-hours（严格 { startHour, endHour } 或 { startHour: null, endHour: null }）
//    并回读 effective，支持跨夜“次日 / Next day”标识、起止同小时拦截、账号时区展示与紧急询盘升级绕过开关（role="switch"）；
// 5. 全交互控件 min-h-11（>=44px），空态、加载态与 401/403/503 错误一键重试恢复完整闭环。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOTIFIABLE_EVENTS } from '@platform/core'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'

const { requireSessionMock, demoGuardMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  demoGuardMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: demoGuardMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const NOTIF_DIR = resolve(HERE, '../src/app/settings/notifications')

const DEVICE_UUID_1 = '11111111-2222-4333-8444-555555555555'
const DEVICE_UUID_2 = '22222222-3333-4444-8555-666666666666'
const DEVICE_UUID_3 = '33333333-4444-4555-8666-777777777777'
const SESSION_TENANT_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const SESSION_USER_UUID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'

interface PushDeviceRecord {
  readonly id: string
  readonly label: string | null
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  readonly lastSeenAt?: string | null
}

interface EffectivePreferenceView {
  readonly channels: readonly string[] | null
  readonly digest: boolean | null
  readonly quietStartMinute: number | null
  readonly quietEndMinute: number | null
  readonly timeZone: string | null
}

interface NotificationsModelModule {
  readonly SLA_REMIND_MIN: number
  readonly SLA_REMIND_MAX: number
  readonly SLA_ESCALATE_MIN: number
  readonly SLA_ESCALATE_MAX: number
  readonly DEFAULT_FALLBACK_CHANNELS: readonly string[]
  readonly ESCALATION_RECIPIENT_ROLES: readonly string[]
  readonly parsePushDevicesPayload: (raw: unknown) => { ok: true; value: { items: readonly PushDeviceRecord[]; nextCursor: string | null } } | { ok: false }
  readonly inferDevicePlatform: (label: string | null) => 'ios' | 'android' | 'desktop' | 'unknown'
  readonly sanitizeDeviceLabel: (label: string | null, ordinal: number, fallbackPrefix: string) => string
  readonly parseInquiryEscalationPayload: (raw: unknown) => { ok: true; value: { remindMinutes: number; escalateMinutes: number } } | { ok: false }
  readonly validateEscalationDraft: (
    remindInput: string,
    escalateInput: string,
  ) =>
    | { ok: true; value: { remindMinutes: number; escalateMinutes: number } }
    | { ok: false; field: 'remindMinutes' | 'escalateMinutes'; reason: 'invalid_remind' | 'invalid_escalate' | 'escalate_before_remind' }
  readonly parseEffectivePreferencePayload: (raw: unknown) => { ok: true; value: EffectivePreferenceView } | { ok: false }
  readonly validateQuietHoursWindow: (
    startHour: number,
    endHour: number,
  ) => { ok: true; overnight: boolean } | { ok: false; reason: 'same_hour' | 'out_of_range' }
  readonly formatHourClock: (hour: number) => string
  readonly moveChannelOrder: <T>(list: readonly T[], index: number, direction: 'up' | 'down') => T[]
}

interface NotificationsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly vapidConfigured?: boolean
  readonly permissionOverride?: 'granted' | 'denied' | 'default' | 'unsupported'
}

interface NotificationsWorkbenchModule {
  readonly NotificationsWorkbench: ComponentType<NotificationsWorkbenchProps>
}

interface NotificationsPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadNotifModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(NOTIF_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLSelectElement value setter')
  setter.call(el, value)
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

describe('ADM-PUSH-DEVICES-ESCALATION-UI · 独占路径结构、Tokens v2、双语键对称与纯领域模型', () => {
  it('路由与模块齐全、RSC 边界与 Tokens v2 零违规、中英双语键 100% 对称且零内部编号泄漏', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'notifications-model.ts',
      'notifications-workbench.tsx',
      'push-devices-panel.tsx',
      'escalation-routing-panel.tsx',
      'quiet-hours-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(NOTIF_DIR, rel)), `缺少 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(NOTIF_DIR, 'notifications-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(NOTIF_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/
    for (const entry of readdirSync(NOTIF_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const content = readFileSync(join(NOTIF_DIR, entry), 'utf8')
      expect(content, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${entry} 禁止使用非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
    }

    const zhRaw = JSON.parse(readFileSync(join(NOTIF_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(NOTIF_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    const forbiddenCopyLeak = /\b(?:UI-MB-09|UI-DK-26|UI-DX-07|A6-0[1-9]|B-008|R3)\b|原型|模拟|prototype/i
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不可含内部代号或模拟词`).not.toMatch(forbiddenCopyLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文不可残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不可含内部代号或模拟词`).not.toMatch(forbiddenCopyLeak)
    }
  })

  it('notifications-model 纯函数严格校验推送设备、脱敏标签、升级 SLA 阈值、合并偏好与渠道回退顺序', async () => {
    const model = await loadNotifModule<NotificationsModelModule>('notifications-model.ts')

    expect(model.SLA_REMIND_MIN).toBe(1)
    expect(model.SLA_REMIND_MAX).toBe(1440)
    expect(model.SLA_ESCALATE_MIN).toBe(1)
    expect(model.SLA_ESCALATE_MAX).toBe(10080)
    expect(model.DEFAULT_FALLBACK_CHANNELS).toEqual(['IN_APP', 'EMAIL', 'WEB_PUSH'])
    expect(model.ESCALATION_RECIPIENT_ROLES.length).toBeGreaterThanOrEqual(3)

    // 推送设备解析与脱敏标签
    const parsedDevices = model.parsePushDevicesPayload({
      items: [
        { id: DEVICE_UUID_1, label: 'iPhone 16 Safari', status: 'ACTIVE' },
        { id: DEVICE_UUID_2, label: null, status: 'REVOKED' },
      ],
      nextCursor: DEVICE_UUID_3,
    })
    expect(parsedDevices.ok).toBe(true)
    expect(model.parsePushDevicesPayload({ items: [{ id: 'not-a-uuid', label: 'Chrome', status: 'ACTIVE' }], nextCursor: null }).ok).toBe(false)

    expect(model.inferDevicePlatform('iPhone 16 Pro · Mobile Safari')).toBe('ios')
    expect(model.inferDevicePlatform('Pixel 9 Chrome Android')).toBe('android')
    expect(model.inferDevicePlatform('macOS Chrome 134')).toBe('desktop')
    expect(model.inferDevicePlatform(null)).toBe('unknown')

    // 任何嵌入在 label 中的原始 UUID 都必须被剥离，空白回退到序号友好名
    const sanitizedWithUuid = model.sanitizeDeviceLabel(`MacBook Safari (${DEVICE_UUID_1})`, 1, 'Registered device')
    expect(sanitizedWithUuid).not.toContain(DEVICE_UUID_1)
    expect(sanitizedWithUuid).toContain('MacBook Safari')
    expect(model.sanitizeDeviceLabel(null, 2, 'Registered device')).toBe('Registered device #2')

    // 升级 SLA 解析与草稿校验
    expect(model.parseInquiryEscalationPayload({ remindMinutes: 15, escalateMinutes: 120 })).toEqual({
      ok: true,
      value: { remindMinutes: 15, escalateMinutes: 120 },
    })
    expect(model.parseInquiryEscalationPayload({ remindMinutes: 0, escalateMinutes: 30 }).ok).toBe(false)
    expect(model.parseInquiryEscalationPayload({ remindMinutes: 15, escalateMinutes: 120, extra: true }).ok).toBe(false)

    expect(model.validateEscalationDraft('15', '120')).toEqual({
      ok: true,
      value: { remindMinutes: 15, escalateMinutes: 120 },
    })
    expect(model.validateEscalationDraft('0', '30')).toEqual({
      ok: false,
      field: 'remindMinutes',
      reason: 'invalid_remind',
    })
    expect(model.validateEscalationDraft('1441', '2000')).toEqual({
      ok: false,
      field: 'remindMinutes',
      reason: 'invalid_remind',
    })
    expect(model.validateEscalationDraft('15', '10081')).toEqual({
      ok: false,
      field: 'escalateMinutes',
      reason: 'invalid_escalate',
    })
    expect(model.validateEscalationDraft('1.5', '30')).toEqual({
      ok: false,
      field: 'remindMinutes',
      reason: 'invalid_remind',
    })
    expect(model.validateEscalationDraft('60', '30')).toEqual({
      ok: false,
      field: 'escalateMinutes',
      reason: 'escalate_before_remind',
    })

    // 免打扰与渠道回退顺序
    expect(model.validateQuietHoursWindow(22, 7)).toEqual({ ok: true, overnight: true })
    expect(model.validateQuietHoursWindow(12, 12)).toEqual({ ok: false, reason: 'same_hour' })
    expect(model.formatHourClock(7)).toBe('07:00')
    expect(model.moveChannelOrder(['IN_APP', 'EMAIL', 'WEB_PUSH'], 2, 'up')).toEqual(['IN_APP', 'WEB_PUSH', 'EMAIL'])
    expect(model.moveChannelOrder(['IN_APP', 'EMAIL', 'WEB_PUSH'], 0, 'up')).toEqual(['IN_APP', 'EMAIL', 'WEB_PUSH'])
  })
})

describe('ADM-PUSH-DEVICES-ESCALATION-UI · 真实 API 接线、设备停用二次确认、SLA 升级路由与免打扰配置', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  function installDefaultApiRouter(overrides?: {
    devices?: readonly PushDeviceRecord[]
    nextCursor?: string | null
    escalation?: { remindMinutes: number; escalateMinutes: number }
    effectiveByEvent?: Partial<Record<string, EffectivePreferenceView>>
  }) {
    let devicesState: PushDeviceRecord[] = [
      ...(overrides?.devices ?? [
        { id: DEVICE_UUID_1, label: `iPhone 16 Safari ${DEVICE_UUID_1}`, status: 'ACTIVE' },
        { id: DEVICE_UUID_2, label: 'macOS Chrome Desktop', status: 'EXPIRED' },
      ]),
    ]
    let cursorState: string | null = overrides?.nextCursor ?? null
    let escalationState = { ...(overrides?.escalation ?? { remindMinutes: 10, escalateMinutes: 45 }) }
    let quietState: { startMinute: number | null; endMinute: number | null; timeZone: string | null } = {
      startMinute: 1320,
      endMinute: 420,
      timeZone: 'Asia/Shanghai',
    }

    fetchMock.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), window.location.origin)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/notifications/push-devices' && method === 'GET') {
        const after = url.searchParams.get('after')
        if (after === DEVICE_UUID_2) {
          return jsonResponse({
            items: [{ id: DEVICE_UUID_3, label: 'Pixel 9 Android Chrome', status: 'REVOKED' }],
            nextCursor: null,
          })
        }
        return jsonResponse({ items: devicesState, nextCursor: cursorState })
      }

      if (url.pathname.startsWith('/api/notifications/push-devices/') && method === 'DELETE') {
        const targetId = decodeURIComponent(url.pathname.slice('/api/notifications/push-devices/'.length))
        devicesState = devicesState.map((item) => (item.id === targetId ? { ...item, status: 'REVOKED' } : item))
        cursorState = null
        return new Response(null, { status: 204 })
      }

      if (url.pathname === '/api/notifications/inquiry-escalation') {
        if (url.search) return jsonResponse({ code: 'invalid_input' }, 400)
        if (method === 'GET') {
          return jsonResponse(escalationState)
        }
        if (method === 'POST') {
          const rawBody = typeof init?.body === 'string' ? init.body : ''
          const parsed = JSON.parse(rawBody) as { remindMinutes: number; escalateMinutes: number }
          const changed = parsed.remindMinutes !== escalationState.remindMinutes || parsed.escalateMinutes !== escalationState.escalateMinutes
          escalationState = { remindMinutes: parsed.remindMinutes, escalateMinutes: parsed.escalateMinutes }
          return jsonResponse({ changed })
        }
      }

      if (url.pathname === '/api/notifications/preferences/effective' && method === 'GET') {
        const eventType = url.searchParams.get('eventType') ?? ''
        if (url.searchParams.size !== 1 || !NOTIFIABLE_EVENTS.includes(eventType as (typeof NOTIFIABLE_EVENTS)[number])) {
          return jsonResponse({ code: 'invalid_input' }, 400)
        }
        const custom = overrides?.effectiveByEvent?.[eventType]
        if (custom) return jsonResponse({ preference: custom })
        return jsonResponse({
          preference: {
            channels: eventType === 'inquiry.unattended' ? ['EMAIL', 'WEB_PUSH'] : ['IN_APP', 'EMAIL'],
            digest: false,
            quietStartMinute: quietState.startMinute,
            quietEndMinute: quietState.endMinute,
            timeZone: quietState.timeZone,
          },
        })
      }

      if (url.pathname === '/api/notifications/quiet-hours' && method === 'POST') {
        if (url.search) return jsonResponse({ code: 'invalid_input' }, 400)
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        const parsed = JSON.parse(rawBody) as Record<string, unknown>
        // 严格模拟后端 z.strictObject({ startHour, endHour })
        if (Object.keys(parsed).sort().join(',') !== 'endHour,startHour') {
          return jsonResponse({ code: 'invalid_input' }, 400)
        }
        if (parsed.startHour === null && parsed.endHour === null) {
          quietState = { ...quietState, startMinute: null, endMinute: null }
          return jsonResponse({ startHour: null, endHour: null })
        }
        if (typeof parsed.startHour === 'number' && typeof parsed.endHour === 'number' && parsed.startHour !== parsed.endHour) {
          quietState = {
            ...quietState,
            startMinute: parsed.startHour * 60,
            endMinute: parsed.endHour * 60,
          }
          return jsonResponse({ startHour: parsed.startHour, endHour: parsed.endHour })
        }
        return jsonResponse({ code: 'invalid_input' }, 400)
      }

      return jsonResponse({ code: 'external_unavailable', detail: 'private-backend-detail' }, 503)
    })
  }

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: SESSION_TENANT_UUID,
      userId: SESSION_USER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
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

  it('未登录会话在服务端 page.tsx 先行拦截，不触发任何客户端通知 API 请求', async () => {
    const redirectErr = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' })
    requireSessionMock.mockRejectedValueOnce(redirectErr)
    const { default: SettingsNotificationsPage } = await loadNotifModule<NotificationsPageModule>('page.tsx')
    await expect(SettingsNotificationsPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['zh-CN', 'en'] as const)('完整服务端页面渲染 (%s)：四路接口首屏加载、触控 min-h-11、零原始 ID 泄漏与英文零中文残留', async (locale) => {
    activeLocale = locale
    installDefaultApiRouter({ nextCursor: DEVICE_UUID_2 })

    const { default: SettingsNotificationsPage } = await loadNotifModule<NotificationsPageModule>('page.tsx')
    const pageEl = await SettingsNotificationsPage()
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/settings/notifications')
    const shellTree = await AppShell(pageEl.props)

    await act(async () => {
      root.render(withIntl(locale, shellTree))
    })
    await flushUi()

    const main = mustQuery<HTMLElement>(host, 'main#main')
    expect(main.querySelectorAll('h1')).toHaveLength(1)
    expect(main.querySelector('a[href="/settings"]')).not.toBeNull()

    // 验证首屏接通 push-devices、inquiry-escalation 与 effective preferences
    const requestedUrls = fetchMock.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input))
    expect(requestedUrls.some((u) => u.includes('/api/notifications/push-devices'))).toBe(true)
    expect(requestedUrls.some((u) => u.endsWith('/api/notifications/inquiry-escalation'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('/api/notifications/preferences/effective?eventType=inquiry.received'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('/api/notifications/preferences/effective?eventType=inquiry.unattended'))).toBe(true)

    // 零原始内部 UUID / 会话 ID 泄漏（包括嵌入在设备标签中的 UUID 也已被脱敏）
    for (const secretId of [DEVICE_UUID_1, DEVICE_UUID_2, DEVICE_UUID_3, SESSION_TENANT_UUID, SESSION_USER_UUID, 'private-backend-detail']) {
      expect(main.innerHTML).not.toContain(secretId)
    }

    // 全部交互控件满足 min-h-11（>=44px）
    for (const control of main.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"])')) {
      expect(control.className, `控件缺少 min-h-11: ${control.tagName}#${control.id || control.textContent}`).toContain('min-h-11')
    }
    for (const switchField of main.querySelectorAll<HTMLElement>('[data-slot="switch-field"]')) {
      expect(switchField.className).toContain('min-h-11')
    }

    if (locale === 'en') {
      expect(main.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('推送设备管理（UI-MB-09）：游标加载更多、二次确认停用设备（DELETE + 回读）、权限被拒恢复指引、iOS 引导与 VAPID 未配置诚实降级', async () => {
    installDefaultApiRouter({ nextCursor: DEVICE_UUID_2 })
    const { NotificationsWorkbench } = await loadNotifModule<NotificationsWorkbenchModule>('notifications-workbench.tsx')

    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(NotificationsWorkbench, {
            locale: 'zh-CN',
            vapidConfigured: false,
            permissionOverride: 'denied',
          }),
        ),
      )
    })
    await flushUi()

    // 初始 2 台设备，且权限被拒恢复说明已显示
    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(2)
    expect(host.querySelector('[data-state="push-permission-denied"]')).not.toBeNull()

    // 展开 iOS 添加到主屏幕分步引导
    const iosGuideBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="toggle-ios-guide"]')
    expect(iosGuideBtn.getAttribute('aria-expanded')).toBe('false')
    await act(async () => iosGuideBtn.click())
    expect(iosGuideBtn.getAttribute('aria-expanded')).toBe('true')

    // 点击登记/测试本机推送 -> VAPID / 推送通道未配置时诚实降级，绝不伪造已送达或新增假设备
    const registerBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="register-push-device"]')
    await act(async () => registerBtn.click())
    await flushUi()
    const degradedNotice = mustQuery<HTMLElement>(host, '[data-state="push-provider-unconfigured"]')
    expect(degradedNotice.textContent?.trim()).toBeTruthy()
    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(2)

    // 游标分页加载更多设备（?after=DEVICE_UUID_2）且 DOM 不泄露游标 UUID
    const loadMoreBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="load-more-devices"]')
    await act(async () => loadMoreBtn.click())
    await flushUi()
    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(3)
    expect(host.innerHTML).not.toContain(DEVICE_UUID_2)
    expect(host.innerHTML).not.toContain(DEVICE_UUID_3)

    // 停用第 1 台 ACTIVE 设备：点击触发按钮只打开确认框，不发 DELETE
    const revokeBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="request-revoke-device"]')
    expect(revokeBtns.length).toBe(2) // 前两台 ACTIVE / EXPIRED 可停用，第 3 台 REVOKED 不可重复停用
    const deleteCallsBefore = fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').length
    expect(deleteCallsBefore).toBe(0)

    await act(async () => revokeBtns[0]?.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    expect(dialog.innerHTML).not.toContain(DEVICE_UUID_1)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0)

    // 先点取消：不发 DELETE
    const cancelBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="cancel"]')
    await act(async () => cancelBtn.click())
    await flushUi()
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0)

    // 再次打开并点击确认：发 DELETE /api/notifications/push-devices/<DEVICE_UUID_1> 并回读列表
    await act(async () => host.querySelectorAll<HTMLButtonElement>('button[data-action="request-revoke-device"]')[0]?.click())
    await flushUi()
    const reopenedDialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    const confirmBtn = mustQuery<HTMLButtonElement>(reopenedDialog, 'button[data-action="confirm"]')
    await act(async () => confirmBtn.click())
    await flushUi()

    const deleteCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
    expect(deleteCalls).toHaveLength(1)
    expect(String(deleteCalls[0]?.[0])).toBe(`/api/notifications/push-devices/${DEVICE_UUID_1}`)
  })

  it('询盘升级路由（UI-DK-26）：SLA 阈值越界与倒挂前端拦截、合法 POST + 回读回执、键盘调整渠道回退优先级与合并生效偏好切换', async () => {
    installDefaultApiRouter({ escalation: { remindMinutes: 10, escalateMinutes: 45 } })
    const { NotificationsWorkbench } = await loadNotifModule<NotificationsWorkbenchModule>('notifications-workbench.tsx')

    await act(async () => {
      root.render(withIntl('en', h(NotificationsWorkbench, { locale: 'en' })))
    })
    await flushUi()

    const remindInput = mustQuery<HTMLInputElement>(host, '#escalation-remind-minutes')
    const escalateInput = mustQuery<HTMLInputElement>(host, '#escalation-escalate-minutes')
    const saveEscalationBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-escalation"]')

    expect(remindInput.value).toBe('10')
    expect(escalateInput.value).toBe('45')
    expect(remindInput.getAttribute('aria-invalid')).toBe('false')
    expect(escalateInput.getAttribute('aria-invalid')).toBe('false')

    // 1) 非法 SLA 倒挂（remindMinutes=90 > escalateMinutes=30）-> 零 POST + aria-invalid + 聚焦 + role="alert"
    fetchMock.mockClear()
    await act(async () => {
      setInputValue(remindInput, '90')
      setInputValue(escalateInput, '30')
    })
    await act(async () => saveEscalationBtn.click())
    await flushUi()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(escalateInput.getAttribute('aria-invalid')).toBe('true')
    expect(escalateInput.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.activeElement).toBe(escalateInput)
    expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy()

    // 2) 越界分钟（remindMinutes=1441）同样零 POST 拦截并聚焦 remindInput
    await act(async () => {
      setInputValue(remindInput, '1441')
      setInputValue(escalateInput, '2000')
    })
    await act(async () => saveEscalationBtn.click())
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(remindInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(remindInput)

    // 3) 合法修改为 15 / 120：触发 beforeunload 未保存守卫，提交后 POST + GET 回读并清除 dirty
    await act(async () => {
      setInputValue(remindInput, '15')
      setInputValue(escalateInput, '120')
    })
    const dirtyUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(dirtyUnload)
    expect(dirtyUnload.defaultPrevented).toBe(true)

    await act(async () => saveEscalationBtn.click())
    await flushUi()

    const postCall = fetchMock.mock.calls.find(([u, init]) => String(u) === '/api/notifications/inquiry-escalation' && init?.method === 'POST')
    expect(postCall).toBeDefined()
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({ remindMinutes: 15, escalateMinutes: 120 })
    const readbackCall = fetchMock.mock.calls.find(([u, init]) => String(u) === '/api/notifications/inquiry-escalation' && (init?.method ?? 'GET') === 'GET')
    expect(readbackCall).toBeDefined()

    const cleanUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanUnload)
    expect(cleanUnload.defaultPrevented).toBe(false)

    // 4) 键盘可达的渠道回退顺序上移按钮与接收角色选择
    const recipientSelect = mustQuery<HTMLSelectElement>(host, '#escalation-recipient-role')
    await act(async () => setSelectValue(recipientSelect, 'TENANT_OWNER'))
    expect(recipientSelect.value).toBe('TENANT_OWNER')

    const rowsBefore = Array.from(host.querySelectorAll('[data-slot="fallback-channel-row"]')).map((el) => el.getAttribute('data-channel'))
    expect(rowsBefore).toEqual(['IN_APP', 'EMAIL', 'WEB_PUSH'])
    const moveUpBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="move-channel-up"]')
    await act(async () => moveUpBtns[2]?.click())
    const rowsAfter = Array.from(host.querySelectorAll('[data-slot="fallback-channel-row"]')).map((el) => el.getAttribute('data-channel'))
    expect(rowsAfter).toEqual(['IN_APP', 'WEB_PUSH', 'EMAIL'])

    // 5) 合并生效偏好事件切换（读取 /api/notifications/preferences/effective?eventType=payment.disputed）
    fetchMock.mockClear()
    const eventSwitchBtn = mustQuery<HTMLButtonElement>(host, 'button[data-effective-event="payment.disputed"]')
    await act(async () => eventSwitchBtn.click())
    await flushUi()
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/notifications/preferences/effective?eventType=payment.disputed')).toBe(true)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('免打扰配置（UI-DK-26）与空态/错误重试：同小时拦截、跨夜保存与清除严格对齐后端 schema、紧急询盘绕过开关与 503 恢复', async () => {
    installDefaultApiRouter({ devices: [] })
    const { NotificationsWorkbench } = await loadNotifModule<NotificationsWorkbenchModule>('notifications-workbench.tsx')

    await act(async () => {
      root.render(withIntl('zh-CN', h(NotificationsWorkbench, { locale: 'zh-CN' })))
    })
    await flushUi()

    // 空设备列表渲染干净空态，无报错
    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(0)
    expect(host.querySelector('[data-state="push-devices-empty"]')).not.toBeNull()

    const startSelect = mustQuery<HTMLSelectElement>(host, '#quiet-hours-start')
    const endSelect = mustQuery<HTMLSelectElement>(host, '#quiet-hours-end')
    const urgentSwitch = mustQuery<HTMLButtonElement>(host, '#quiet-hours-urgent-bypass')
    const saveQuietBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-quiet-hours"]')
    const clearQuietBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="clear-quiet-hours"]')

    // 账号时区回显自 effective.timeZone
    expect(host.textContent).toContain('Asia/Shanghai')

    // 紧急询盘绕过开关具备 role="switch" 并可切换 aria-checked
    expect(urgentSwitch.getAttribute('role')).toBe('switch')
    const initialChecked = urgentSwitch.getAttribute('aria-checked')
    await act(async () => urgentSwitch.click())
    expect(urgentSwitch.getAttribute('aria-checked')).toBe(initialChecked === 'true' ? 'false' : 'true')

    // 1) 起止同小时前端拦截（零 POST + aria-invalid + 聚焦结束时间）
    fetchMock.mockClear()
    await act(async () => {
      setSelectValue(startSelect, '9')
      setSelectValue(endSelect, '9')
    })
    await act(async () => saveQuietBtn.click())
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(endSelect.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(endSelect)

    // 2) 设置跨夜 23 -> 6 保存：POST /api/notifications/quiet-hours 仅含严格 { startHour: 23, endHour: 6 } 并回读 effective
    await act(async () => {
      setSelectValue(startSelect, '23')
      setSelectValue(endSelect, '6')
    })
    expect(host.textContent).toContain('次日')
    await act(async () => saveQuietBtn.click())
    await flushUi()

    const quietPost = fetchMock.mock.calls.find(([u, init]) => String(u) === '/api/notifications/quiet-hours' && init?.method === 'POST')
    expect(quietPost).toBeDefined()
    expect(JSON.parse(String(quietPost?.[1]?.body))).toStrictEqual({ startHour: 23, endHour: 6 })
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/notifications/preferences/effective?eventType=inquiry.unattended'))).toBe(true)

    // 3) 清除免打扰：POST { startHour: null, endHour: null } 并回读 effective
    fetchMock.mockClear()
    await act(async () => clearQuietBtn.click())
    await flushUi()
    const clearPost = fetchMock.mock.calls.find(([u, init]) => String(u) === '/api/notifications/quiet-hours' && init?.method === 'POST')
    expect(JSON.parse(String(clearPost?.[1]?.body))).toStrictEqual({ startHour: null, endHour: null })

    // 4) 接口 503 故障与一键重试恢复：绝不泄露后端 detail，重试后恢复正常数据
    await act(async () => root.unmount())
    root = createRoot(host)
    fetchMock.mockReset().mockResolvedValue(jsonResponse({ code: 'external_unavailable', detail: 'private-backend-detail' }, 503))

    await act(async () => {
      root.render(withIntl('zh-CN', h(NotificationsWorkbench, { locale: 'zh-CN' })))
    })
    await flushUi()

    expect(host.querySelectorAll('[role="alert"]').length).toBeGreaterThanOrEqual(1)
    expect(host.innerHTML).not.toContain('private-backend-detail')

    installDefaultApiRouter({
      devices: [{ id: DEVICE_UUID_1, label: 'Office Desktop Chrome', status: 'ACTIVE' }],
      escalation: { remindMinutes: 20, escalateMinutes: 90 },
    })
    const reloadDevicesBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="reload-push-devices"]')
    const reloadEscalationBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="reload-escalation"]')
    await act(async () => {
      reloadDevicesBtn.click()
      reloadEscalationBtn.click()
    })
    await flushUi()

    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(1)
    expect(mustQuery<HTMLInputElement>(host, '#escalation-remind-minutes').value).toBe('20')
    expect(mustQuery<HTMLInputElement>(host, '#escalation-escalate-minutes').value).toBe('90')
  })
})
