// @vitest-environment happy-dom
// ADM-NOTIFY-PREFS-MOBILE（UI-MB-09 / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径结构与卫生守卫：/settings/notify-preferences 下 page.tsx、loading.tsx、error.tsx、
//    notify-prefs-model.ts（纯 RSC 零 'use client'）、notify-prefs-workbench.tsx、event-channel-matrix-panel.tsx、
//    quiet-hours-editor-panel.tsx、push-devices-ios-panel.tsx、messages.zh-CN.json、messages.en.json 齐全；
//    Tokens v2 零硬编码 hex / rgb / 非语义原始色板、零 100vw 横向溢出；中英双语字典 100% 递归对称、英文零中文残留、零内部代号泄漏；
// 2. 纯领域模型：36 位 UUID 全量确定性脱敏（WSP / MBR / DEV 短码）、8 项核心事件均隶属 @platform/core NOTIFIABLE_EVENTS、
//    矩阵草稿派生与 PUT 载荷构造、免打扰时区与跨午夜校验、推送设备载荷解析与 iOS Safari A06 四步主屏幕引导状态机；
// 3. 路由鉴权与状态边界：未登录服务端先行拦截零请求、本地未开通演示租户渲染 LocalDemoNotice、loading.tsx / error.tsx 无障碍且不泄漏堆栈；
// 4. 事件 × 渠道矩阵编辑与保存：并发读取 /api/notifications/preferences/effective，支持新询盘、高优升级、报价状态、站点发布质检、
//    账单提醒、安全告警在站内信 / 邮件 / 网页推送三渠道与摘要模式的开关编辑，PUT /api/notifications/preferences 保存后回读一致；
//    推送通道未连接（B-008）时诚实隐藏网页推送列并说明原因；后端 404/501 时保留输入诚实降级，503 时保留输入报错可重试；
// 5. 免打扰时段编辑：对接 POST /api/notifications/quiet-hours + 时区与紧急升级穿透开关编辑保存、跨午夜“次日 / Next day”徽标、
//    同小时非法输入前端拦截（零请求 + aria-invalid + 聚焦首错 + role="alert"）与一键清除免打扰；
// 6. 推送设备管理与 iPhone 网页推送引导（A06）：对接 GET /api/notifications/push-devices（支持 ?after=<uuid> 游标分页）
//    与 ConfirmDialog 二次确认停用 DELETE /api/notifications/push-devices/[id]；iOS Safari「分享 -> 添加到主屏幕 -> 打开主屏图标 -> 授权通知」
//    四步检测引导卡，以及浏览器权限为 denied 时的清晰恢复指引；全交互控件 min-h-11（>=44px），全 DOM 零 36 位 UUID 泄漏。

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
const ROUTE_DIR = resolve(HERE, '../src/app/settings/notify-preferences')

const TENANT_UUID = '11111111-aaaa-4bbb-8ccc-222222222222'
const USER_UUID = '33333333-bbbb-4ccc-8ddd-444444444444'
const DEVICE_UUID_1 = '55555555-cccc-4ddd-8eee-666666666666'
const DEVICE_UUID_2 = '77777777-dddd-4eee-8fff-888888888888'
const DEVICE_UUID_3 = '99999999-eeee-4fff-8aaa-000000000000'
const RAW_UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type MatrixChannelCode = 'IN_APP' | 'EMAIL' | 'WEB_PUSH'
type PushPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'
type IosGuideStepStatus = 'done' | 'current' | 'upcoming'

interface EffectivePreferenceSnapshot {
  readonly channels: readonly string[] | null
  readonly digest: boolean | null
  readonly quietStartMinute: number | null
  readonly quietEndMinute: number | null
  readonly timeZone: string | null
}

interface EventChannelRowDraft {
  readonly eventType: string
  readonly inApp: boolean
  readonly email: boolean
  readonly webPush: boolean
  readonly digest: boolean
  readonly inheritedDefault: boolean
}

interface PushDeviceRecord {
  readonly id: string
  readonly shortRef: string
  readonly label: string | null
  readonly status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  readonly lastSeenAt?: string | null
}

interface IosWebPushGuideState {
  readonly isIosDevice: boolean
  readonly isSafariBrowser: boolean
  readonly isStandalonePwa: boolean
  readonly canRequestPushInCurrentContext: boolean
  readonly stepStatuses: readonly [IosGuideStepStatus, IosGuideStepStatus, IosGuideStepStatus, IosGuideStepStatus]
}

interface NotifyPrefsContext {
  readonly workspaceRef: string
  readonly memberRef: string
  readonly pushChannelConnected: boolean
}

interface NotifyPrefsModelModule {
  readonly MATRIX_EVENT_KEYS: readonly string[]
  readonly MATRIX_CHANNELS: readonly MatrixChannelCode[]
  readonly COMMON_IANA_TIMEZONES: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, prefix?: string) => string
  readonly toShortRef: (rawId: string, prefix: string) => string
  readonly buildNotifyPrefsContext: (input: { rawTenantId: string; rawUserId: string; pushChannelConnected?: boolean }) => NotifyPrefsContext
  readonly parseEffectivePreferencePayload: (raw: unknown) => { ok: true; value: EffectivePreferenceSnapshot } | { ok: false }
  readonly deriveRowDraftFromEffective: (eventType: string, effective: EffectivePreferenceSnapshot | null) => EventChannelRowDraft
  readonly toggleRowChannel: (row: EventChannelRowDraft, channel: MatrixChannelCode) => EventChannelRowDraft
  readonly buildPreferencesPutBody: (
    rows: readonly EventChannelRowDraft[],
    options?: { pushChannelConnected?: boolean; preservedWebPushByEvent?: Readonly<Record<string, boolean>> },
  ) => { preferences: ReadonlyArray<{ eventType: string; channels: readonly MatrixChannelCode[]; digest: boolean }> }
  readonly isValidIanaTimeZone: (tz: string) => boolean
  readonly validateQuietHoursDraft: (input: {
    startHour: number
    endHour: number
    timeZone: string
  }) =>
    | { ok: true; overnight: boolean; durationHours: number }
    | { ok: false; field: 'endHour' | 'timeZone'; reason: 'same_hour' | 'out_of_range' | 'invalid_timezone' }
  readonly formatHourClock: (hour: number) => string
  readonly formatMinuteClock: (minute: number) => string
  readonly parsePushDevicesPayload: (raw: unknown) => { ok: true; value: { items: readonly PushDeviceRecord[]; nextCursor: string | null } } | { ok: false }
  readonly inferDevicePlatform: (label: string | null) => 'ios' | 'android' | 'desktop' | 'unknown'
  readonly sanitizeDeviceLabel: (label: string | null, ordinal: number, fallbackPrefix: string) => string
  readonly detectIosWebPushEnvironment: (input: {
    userAgent: string
    maxTouchPoints?: number
    standalone: boolean
    permission: PushPermissionState
  }) => IosWebPushGuideState
}

interface NotifyPrefsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: NotifyPrefsContext
  readonly pushChannelConnected?: boolean
  readonly permissionOverride?: PushPermissionState
  readonly userAgentOverride?: string
  readonly standaloneOverride?: boolean
  readonly onRequestPushPermission?: () => Promise<PushPermissionState>
}

interface NotifyPrefsWorkbenchModule {
  readonly NotifyPrefsWorkbench: ComponentType<NotifyPrefsWorkbenchProps>
}

interface NotifyPrefsPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ROUTE_DIR, fileName))) as T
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

async function flushUi(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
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

describe('ADM-NOTIFY-PREFS-MOBILE · 独占路由结构、Tokens v2、双语 100% 递归对称与纯领域模型', () => {
  it('1. 路由文件齐全、RSC 边界严密、Tokens v2 零硬编码色值与零 100vw、双语字典 100% 对称且零内部代号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'notify-prefs-model.ts',
      'notify-prefs-workbench.tsx',
      'event-channel-matrix-panel.tsx',
      'quiet-hours-editor-panel.tsx',
      'push-devices-ios-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'notify-prefs-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const pageSrc = readFileSync(join(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/

    for (const entry of readdirSync(ROUTE_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const content = readFileSync(join(ROUTE_DIR, entry), 'utf8')
      expect(content, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${entry} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
      expect(content, `${entry} 禁止 100vw 横向溢出隐患`).not.toMatch(/\b100vw\b/)
    }

    const zhRaw = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(50)

    const forbiddenLeak = /\b(?:UI-MB-09|UI-DK-26|UI-DX-07|A06|A6-0[1-9]|B-008|R3)\b|原型|模拟|prototype/i
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部编号或模拟字样`).not.toMatch(forbiddenLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文禁止残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部编号或模拟字样`).not.toMatch(forbiddenLeak)
    }
  })

  it('2. notify-prefs-model 纯函数：36 位 UUID 脱敏、NOTIFIABLE_EVENTS 对齐、矩阵 PUT 载荷、免打扰时区跨午夜校验与 iOS A06 四步环境判定', async () => {
    const model = await loadRouteModule<NotifyPrefsModelModule>('notify-prefs-model.ts')

    // 8 项核心通知事件覆盖新询盘、高优升级、报价状态、站点发布质检、账单提醒与安全告警，且全部属于 NOTIFIABLE_EVENTS
    expect(model.MATRIX_EVENT_KEYS).toEqual([
      'inquiry.received',
      'inquiry.unattended',
      'quote.accepted',
      'site.published',
      'site.publish_failed',
      'wallet.low_balance',
      'payment.failed',
      'security.alert',
    ])
    for (const ev of model.MATRIX_EVENT_KEYS) {
      expect(NOTIFIABLE_EVENTS).toContain(ev)
    }
    expect(model.MATRIX_CHANNELS).toEqual(['IN_APP', 'EMAIL', 'WEB_PUSH'])

    // 36 位 UUID 检测与确定性脱敏
    expect(model.containsRawUuid(`tenant:${TENANT_UUID}`)).toBe(true)
    expect(model.containsRawUuid('WSP-A1B2C3')).toBe(false)
    const redacted = model.redactRawUuid(`Device ${DEVICE_UUID_1} in ${TENANT_UUID}`, 'DEV')
    expect(redacted).not.toMatch(RAW_UUID_REGEX)
    const ctx = model.buildNotifyPrefsContext({ rawTenantId: TENANT_UUID, rawUserId: USER_UUID, pushChannelConnected: true })
    expect(ctx.workspaceRef).toMatch(/^WSP-[A-Z0-9]{6}$/)
    expect(ctx.memberRef).toMatch(/^MBR-[A-Z0-9]{6}$/)
    expect(ctx.workspaceRef).not.toMatch(RAW_UUID_REGEX)
    expect(ctx.memberRef).not.toMatch(RAW_UUID_REGEX)

    // Effective 载荷解析与行草稿派生/切换/PUT 请求体生成
    const parsedEff = model.parseEffectivePreferencePayload({
      preference: {
        channels: ['IN_APP', 'WEB_PUSH'],
        digest: true,
        quietStartMinute: 1320,
        quietEndMinute: 420,
        timeZone: 'Asia/Shanghai',
      },
    })
    expect(parsedEff.ok).toBe(true)
    expect(
      model.parseEffectivePreferencePayload({
        preference: { channels: null, digest: null, quietStartMinute: 600, quietEndMinute: 600, timeZone: 'UTC' },
      }).ok,
    ).toBe(false)

    const defaultRow = model.deriveRowDraftFromEffective('inquiry.received', {
      channels: null,
      digest: null,
      quietStartMinute: null,
      quietEndMinute: null,
      timeZone: null,
    })
    expect(defaultRow).toEqual({
      eventType: 'inquiry.received',
      inApp: true,
      email: true,
      webPush: false,
      digest: false,
      inheritedDefault: true,
    })
    const toggledPush = model.toggleRowChannel(defaultRow, 'WEB_PUSH')
    expect(toggledPush.webPush).toBe(true)
    expect(toggledPush.inheritedDefault).toBe(false)

    const putBodyConnected = model.buildPreferencesPutBody([toggledPush], { pushChannelConnected: true })
    expect(putBodyConnected).toEqual({
      preferences: [{ eventType: 'inquiry.received', channels: ['IN_APP', 'EMAIL', 'WEB_PUSH'], digest: false }],
    })
    // B-008 推送未连接时：不新增隐藏的 WEB_PUSH，但若服务端原本已有 WEB_PUSH 则保留不误删
    const putBodyUnconnected = model.buildPreferencesPutBody([toggledPush], {
      pushChannelConnected: false,
      preservedWebPushByEvent: { 'inquiry.received': false },
    })
    expect(putBodyUnconnected).toEqual({
      preferences: [{ eventType: 'inquiry.received', channels: ['IN_APP', 'EMAIL'], digest: false }],
    })

    // 时区与跨午夜免打扰时段校验
    expect(model.isValidIanaTimeZone('Asia/Shanghai')).toBe(true)
    expect(model.isValidIanaTimeZone('UTC')).toBe(true)
    expect(model.isValidIanaTimeZone('Invalid/Timezone_XYZ')).toBe(false)
    expect(model.validateQuietHoursDraft({ startHour: 22, endHour: 7, timeZone: 'Asia/Shanghai' })).toEqual({
      ok: true,
      overnight: true,
      durationHours: 9,
    })
    expect(model.validateQuietHoursDraft({ startHour: 13, endHour: 14, timeZone: 'UTC' })).toEqual({
      ok: true,
      overnight: false,
      durationHours: 1,
    })
    expect(model.validateQuietHoursDraft({ startHour: 9, endHour: 9, timeZone: 'UTC' })).toEqual({
      ok: false,
      field: 'endHour',
      reason: 'same_hour',
    })
    expect(model.validateQuietHoursDraft({ startHour: 22, endHour: 7, timeZone: 'Not_A_Zone' })).toEqual({
      ok: false,
      field: 'timeZone',
      reason: 'invalid_timezone',
    })
    expect(model.formatHourClock(7)).toBe('07:00')
    expect(model.formatMinuteClock(1350)).toBe('22:30')

    // 设备列表脱敏与 iOS A06 四步检测
    const sanitizedLabel = model.sanitizeDeviceLabel(`iPhone 16 Pro Safari (${DEVICE_UUID_1})`, 1, '已登记终端')
    expect(sanitizedLabel).not.toMatch(RAW_UUID_REGEX)
    expect(sanitizedLabel).toContain('iPhone 16 Pro Safari')

    const iosSafariTab = model.detectIosWebPushEnvironment({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
      standalone: false,
      permission: 'default',
    })
    expect(iosSafariTab.isIosDevice).toBe(true)
    expect(iosSafariTab.isSafariBrowser).toBe(true)
    expect(iosSafariTab.isStandalonePwa).toBe(false)
    expect(iosSafariTab.canRequestPushInCurrentContext).toBe(false)
    expect(iosSafariTab.stepStatuses).toEqual(['done', 'current', 'upcoming', 'upcoming'])

    const iosChromeTab = model.detectIosWebPushEnvironment({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 CriOS/134.0.0.0 Mobile/15E148 Safari/604.1',
      standalone: false,
      permission: 'default',
    })
    expect(iosChromeTab.isIosDevice).toBe(true)
    expect(iosChromeTab.isSafariBrowser).toBe(false)
    expect(iosChromeTab.stepStatuses).toEqual(['current', 'upcoming', 'upcoming', 'upcoming'])

    const iosStandaloneDefault = model.detectIosWebPushEnvironment({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1',
      standalone: true,
      permission: 'default',
    })
    expect(iosStandaloneDefault.isStandalonePwa).toBe(true)
    expect(iosStandaloneDefault.canRequestPushInCurrentContext).toBe(true)
    expect(iosStandaloneDefault.stepStatuses).toEqual(['done', 'done', 'done', 'current'])

    const iosStandaloneGranted = model.detectIosWebPushEnvironment({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1',
      standalone: true,
      permission: 'granted',
    })
    expect(iosStandaloneGranted.stepStatuses).toEqual(['done', 'done', 'done', 'done'])
  })
})

describe('ADM-NOTIFY-PREFS-MOBILE · 路由鉴权、状态边界、事件渠道矩阵、免打扰时段与推送设备 / iPhone A06 引导', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  interface MockServerState {
    preferencesByEvent: Record<string, { channels: string[] | null; digest: boolean | null }>
    quietStartMinute: number | null
    quietEndMinute: number | null
    timeZone: string | null
    urgentBypass: boolean
    devices: Array<{ id: string; label: string | null; status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'; lastSeenAt?: string | null }>
    nextCursor: string | null
    putPreferencesStatus: 200 | 404 | 501 | 503
    quietHoursPostStatus: 200 | 404 | 503
  }

  function installApiRouter(overrides?: Partial<MockServerState>) {
    const state: MockServerState = {
      preferencesByEvent: {
        'inquiry.received': { channels: ['IN_APP', 'EMAIL'], digest: false },
        'inquiry.unattended': { channels: ['IN_APP', 'EMAIL', 'WEB_PUSH'], digest: false },
        'quote.accepted': { channels: ['IN_APP', 'EMAIL'], digest: false },
        'site.published': { channels: ['IN_APP'], digest: true },
        'site.publish_failed': { channels: ['IN_APP', 'EMAIL'], digest: false },
        'wallet.low_balance': { channels: ['IN_APP', 'EMAIL'], digest: false },
        'payment.failed': { channels: ['IN_APP', 'EMAIL'], digest: false },
        'security.alert': { channels: ['IN_APP', 'EMAIL', 'WEB_PUSH'], digest: false },
        ...(overrides?.preferencesByEvent ?? {}),
      },
      quietStartMinute: overrides?.quietStartMinute !== undefined ? overrides.quietStartMinute : 1320,
      quietEndMinute: overrides?.quietEndMinute !== undefined ? overrides.quietEndMinute : 420,
      timeZone: overrides?.timeZone !== undefined ? overrides.timeZone : 'Asia/Shanghai',
      urgentBypass: overrides?.urgentBypass ?? true,
      devices: [
        ...(overrides?.devices ?? [
          {
            id: DEVICE_UUID_1,
            label: `iPhone 16 Pro Safari (${DEVICE_UUID_1})`,
            status: 'ACTIVE',
            lastSeenAt: '2026-12-16T08:15:00Z',
          },
          {
            id: DEVICE_UUID_2,
            label: 'MacBook Chrome Desktop',
            status: 'EXPIRED',
            lastSeenAt: null,
          },
        ]),
      ],
      nextCursor: overrides?.nextCursor !== undefined ? overrides.nextCursor : null,
      putPreferencesStatus: overrides?.putPreferencesStatus ?? 200,
      quietHoursPostStatus: overrides?.quietHoursPostStatus ?? 200,
    }

    fetchMock.mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : null
      const url = new URL(req?.url ?? String(input), window.location.origin)
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/notifications/preferences/effective' && method === 'GET') {
        const eventType = url.searchParams.get('eventType') ?? ''
        if (url.searchParams.size !== 1 || !NOTIFIABLE_EVENTS.includes(eventType as (typeof NOTIFIABLE_EVENTS)[number])) {
          return jsonResponse({ code: 'invalid_input' }, 400)
        }
        const entry = state.preferencesByEvent[eventType] ?? { channels: null, digest: null }
        return jsonResponse({
          preference: {
            channels: entry.channels,
            digest: entry.digest,
            quietStartMinute: state.quietStartMinute,
            quietEndMinute: state.quietEndMinute,
            timeZone: state.timeZone,
          },
        })
      }

      if (url.pathname === '/api/notifications/preferences' && method === 'PUT') {
        if (state.putPreferencesStatus !== 200) {
          return jsonResponse({ code: 'not_implemented', internalId: TENANT_UUID }, state.putPreferencesStatus)
        }
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const parsed = JSON.parse(rawBody) as {
          preferences?: Array<{ eventType: string; channels: string[]; digest: boolean }>
          timeZone?: string
          urgentBypass?: boolean
        }
        if (Array.isArray(parsed.preferences)) {
          for (const item of parsed.preferences) {
            state.preferencesByEvent[item.eventType] = {
              channels: [...item.channels],
              digest: Boolean(item.digest),
            }
          }
        }
        if (typeof parsed.timeZone === 'string') {
          state.timeZone = parsed.timeZone
        }
        if (typeof parsed.urgentBypass === 'boolean') {
          state.urgentBypass = parsed.urgentBypass
        }
        return jsonResponse({ updated: true })
      }

      if (url.pathname === '/api/notifications/quiet-hours' && method === 'POST') {
        if (url.search) return jsonResponse({ code: 'invalid_input' }, 400)
        if (state.quietHoursPostStatus !== 200) {
          return jsonResponse({ code: 'external_unavailable' }, state.quietHoursPostStatus)
        }
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const parsed = JSON.parse(rawBody) as Record<string, unknown>
        // 严格对齐后端 z.strictObject({ startHour, endHour })
        if (Object.keys(parsed).sort().join(',') !== 'endHour,startHour') {
          return jsonResponse({ code: 'invalid_input' }, 400)
        }
        if (parsed.startHour === null && parsed.endHour === null) {
          state.quietStartMinute = null
          state.quietEndMinute = null
          return jsonResponse({ startHour: null, endHour: null })
        }
        if (typeof parsed.startHour === 'number' && typeof parsed.endHour === 'number' && parsed.startHour !== parsed.endHour) {
          state.quietStartMinute = parsed.startHour * 60
          state.quietEndMinute = parsed.endHour * 60
          return jsonResponse({ startHour: parsed.startHour, endHour: parsed.endHour })
        }
        return jsonResponse({ code: 'invalid_input' }, 400)
      }

      if (url.pathname === '/api/notifications/push-devices' && method === 'GET') {
        const after = url.searchParams.get('after')
        if (after === DEVICE_UUID_2) {
          return jsonResponse({
            items: [{ id: DEVICE_UUID_3, label: 'Pixel 9 Android Chrome', status: 'REVOKED', lastSeenAt: null }],
            nextCursor: null,
          })
        }
        return jsonResponse({ items: state.devices, nextCursor: state.nextCursor })
      }

      if (url.pathname.startsWith('/api/notifications/push-devices/') && method === 'DELETE') {
        const deviceId = decodeURIComponent(url.pathname.slice('/api/notifications/push-devices/'.length))
        state.devices = state.devices.map((d) => (d.id === deviceId ? { ...d, status: 'REVOKED' } : d))
        state.nextCursor = null
        return new Response(null, { status: 204 })
      }

      return jsonResponse({ code: 'external_unavailable' }, 503)
    })

    return state
  }

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: TENANT_UUID,
      userId: USER_UUID,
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

  it('3. 路由鉴权、未开通演示守卫与 loading.tsx / error.tsx 状态边界闭环', async () => {
    const redirectErr = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' })
    requireSessionMock.mockRejectedValueOnce(redirectErr)
    const { default: NotifyPrefsPage } = await loadRouteModule<NotifyPrefsPageModule>('page.tsx')
    await expect(NotifyPrefsPage()).rejects.toThrow('NEXT_REDIRECT')
    expect(fetchMock).not.toHaveBeenCalled()

    // 未开通本地演示会话渲染温和 LocalDemoNotice 且不发起客户端请求
    demoGuardMock.mockResolvedValueOnce(true)
    const demoPageEl = await NotifyPrefsPage()
    const demoShell = await AppShell(demoPageEl.props)
    await act(async () => {
      root.render(withIntl('zh-CN', demoShell))
    })
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()

    // loading.tsx 与 error.tsx 校验
    const loadingMod = await loadRouteModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')

    const errorMod = await loadRouteModule<{ default: ComponentType<{ error: Error; reset: () => void }> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(withIntl('en', h(errorMod.default, { error: new Error(`DB_SECRET ${TENANT_UUID}`), reset: resetSpy })))
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.innerHTML).not.toContain('DB_SECRET')
    expect(host.innerHTML).not.toMatch(RAW_UUID_REGEX)
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it.each(['zh-CN', 'en'] as const)('4. 服务端完整页面渲染 (%s)：触控目标 min-h-11、全 DOM 零 36 位 UUID 泄漏与双语零混排', async (locale) => {
    activeLocale = locale
    installApiRouter({ nextCursor: DEVICE_UUID_2 })

    const { default: NotifyPrefsPage } = await loadRouteModule<NotifyPrefsPageModule>('page.tsx')
    const pageEl = await NotifyPrefsPage()
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/settings/notify-preferences')
    const shellTree = await AppShell(pageEl.props)

    await act(async () => {
      root.render(withIntl(locale, shellTree))
    })
    await flushUi()

    const main = mustQuery<HTMLElement>(host, 'main#main')
    expect(main.querySelectorAll('h1')).toHaveLength(1)
    expect(main.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(main.querySelector('a[href="/settings/notifications"]')).not.toBeNull()

    // 全 DOM（含 HTML 属性）零 36 位原始 UUID 泄漏
    expect(main.innerHTML).not.toMatch(RAW_UUID_REGEX)

    // 全部交互控件满足 min-h-11（>=44px）
    for (const control of main.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"])')) {
      expect(control.className, `控件缺少 min-h-11: ${control.tagName}#${control.id || control.textContent}`).toContain('min-h-11')
    }

    if (locale === 'en') {
      expect(main.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('5. 事件 × 渠道矩阵（推送已连接）：三渠道与摘要开关编辑、beforeunload 守卫、PUT 保存并回读 effective 一致', async () => {
    const server = installApiRouter()
    const { NotifyPrefsWorkbench } = await loadRouteModule<NotifyPrefsWorkbenchModule>('notify-prefs-workbench.tsx')

    await act(async () => {
      root.render(withIntl('zh-CN', h(NotifyPrefsWorkbench, { locale: 'zh-CN', pushChannelConnected: true })))
    })
    await flushUi()

    // 8 项事件全部就位且推送列已展示
    expect(host.querySelectorAll('[data-matrix-event]')).toHaveLength(8)
    expect(host.querySelector('[data-state="push-channel-unconnected"]')).toBeNull()

    const inquiryPushSwitch = mustQuery<HTMLButtonElement>(host, 'button[data-matrix-switch="inquiry.received:WEB_PUSH"]')
    const quoteEmailSwitch = mustQuery<HTMLButtonElement>(host, 'button[data-matrix-switch="quote.accepted:EMAIL"]')
    const billingDigestSwitch = mustQuery<HTMLButtonElement>(host, 'button[data-matrix-digest="wallet.low_balance"]')

    expect(inquiryPushSwitch.getAttribute('aria-checked')).toBe('false')
    expect(quoteEmailSwitch.getAttribute('aria-checked')).toBe('true')
    expect(billingDigestSwitch.getAttribute('aria-checked')).toBe('false')

    // 拨动开关 -> 进入草稿态并激活 beforeunload 守卫
    await act(async () => {
      inquiryPushSwitch.click()
      quoteEmailSwitch.click()
      billingDigestSwitch.click()
    })
    expect(inquiryPushSwitch.getAttribute('aria-checked')).toBe('true')
    expect(quoteEmailSwitch.getAttribute('aria-checked')).toBe('false')
    expect(billingDigestSwitch.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[data-state="dirty-draft-banner"]')).not.toBeNull()

    const unloadBeforeSave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadBeforeSave)
    expect(unloadBeforeSave.defaultPrevented).toBe(true)

    // 点击保存 -> PUT /api/notifications/preferences -> 重新读取 GET effective 回读一致
    const saveMatrixBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-matrix-preferences"]')
    fetchMock.mockClear()
    await act(async () => saveMatrixBtn.click())
    await flushUi()

    const putCalls = fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET').toUpperCase() === 'PUT')
    expect(putCalls).toHaveLength(1)
    expect(String(putCalls[0]?.[0])).toBe('/api/notifications/preferences')

    // 服务端状态已被更新且已触发 GET effective 回读校验
    expect(server.preferencesByEvent['inquiry.received']).toEqual({
      channels: ['IN_APP', 'EMAIL', 'WEB_PUSH'],
      digest: false,
    })
    expect(server.preferencesByEvent['quote.accepted']).toEqual({
      channels: ['IN_APP'],
      digest: false,
    })
    expect(server.preferencesByEvent['wallet.low_balance']).toEqual({
      channels: ['IN_APP', 'EMAIL'],
      digest: true,
    })

    const effectiveReadbacks = fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/notifications/preferences/effective?eventType='))
    expect(effectiveReadbacks.length).toBeGreaterThanOrEqual(8)

    expect(mustQuery(host, '[data-state="matrix-save-receipt"]').textContent?.trim()).toBeTruthy()
    expect(inquiryPushSwitch.getAttribute('aria-checked')).toBe('true')
    expect(quoteEmailSwitch.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[data-state="dirty-draft-banner"]')).toBeNull()

    const unloadAfterSave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadAfterSave)
    expect(unloadAfterSave.defaultPrevented).toBe(false)
  })

  it('6. 事件 × 渠道矩阵边界：B-008 推送未连接隐藏推送列并说明原因；后端 404/501 保留输入诚实降级；503 保留输入报错', async () => {
    // 场景 A：pushChannelConnected=false -> 隐藏 WEB_PUSH 列与开关并说明原因，且不泄漏 B-008 代号
    installApiRouter({ putPreferencesStatus: 501 })
    const { NotifyPrefsWorkbench } = await loadRouteModule<NotifyPrefsWorkbenchModule>('notify-prefs-workbench.tsx')

    await act(async () => {
      root.render(withIntl('zh-CN', h(NotifyPrefsWorkbench, { locale: 'zh-CN', pushChannelConnected: false })))
    })
    await flushUi()

    const unconnectedNotice = mustQuery<HTMLElement>(host, '[data-state="push-channel-unconnected"]')
    expect(unconnectedNotice.textContent?.trim()).toBeTruthy()
    expect(unconnectedNotice.textContent).not.toContain('B-008')
    expect(host.querySelectorAll('[data-channel="WEB_PUSH"]')).toHaveLength(0)
    expect(host.querySelectorAll('button[data-channel="IN_APP"]')).toHaveLength(8)
    expect(host.querySelectorAll('button[data-channel="EMAIL"]')).toHaveLength(8)

    // 场景 B：后端 PUT /api/notifications/preferences 返回 501（或 404）-> 保留用户开关输入并展示诚实降级提示（绝不伪造保存成功）
    const siteFailEmailSwitch = mustQuery<HTMLButtonElement>(host, 'button[data-matrix-switch="site.publish_failed:EMAIL"]')
    expect(siteFailEmailSwitch.getAttribute('aria-checked')).toBe('true')
    await act(async () => siteFailEmailSwitch.click())
    expect(siteFailEmailSwitch.getAttribute('aria-checked')).toBe('false')

    const saveBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-matrix-preferences"]')
    await act(async () => saveBtn.click())
    await flushUi()

    expect(siteFailEmailSwitch.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[data-state="matrix-save-receipt"]')).toBeNull()
    const degraded = mustQuery<HTMLElement>(host, '[data-state="matrix-save-degraded"]')
    expect(degraded.textContent?.trim()).toBeTruthy()
    expect(host.innerHTML).not.toMatch(RAW_UUID_REGEX)

    // 场景 C：后端 PUT 返回 503 -> 保留输入并渲染 role="alert" 错误
    installApiRouter({ putPreferencesStatus: 503 })
    await act(async () => saveBtn.click())
    await flushUi()
    expect(siteFailEmailSwitch.getAttribute('aria-checked')).toBe('false')
    expect(mustQuery(host, '[data-state="matrix-save-error"]').getAttribute('role')).toBe('alert')
  })

  it('7. 免打扰时段（Quiet Hours）：时区、起止时间（跨午夜校验与同小时拦截）、紧急升级穿透开关保存回读与一键清除', async () => {
    const server = installApiRouter({ quietStartMinute: 1320, quietEndMinute: 420, timeZone: 'Asia/Shanghai' })
    const { NotifyPrefsWorkbench } = await loadRouteModule<NotifyPrefsWorkbenchModule>('notify-prefs-workbench.tsx')

    await act(async () => {
      root.render(withIntl('en', h(NotifyPrefsWorkbench, { locale: 'en', pushChannelConnected: true })))
    })
    await flushUi()

    const tzSelect = mustQuery<HTMLSelectElement>(host, '#notify-prefs-timezone')
    const startSelect = mustQuery<HTMLSelectElement>(host, '#notify-prefs-quiet-start')
    const endSelect = mustQuery<HTMLSelectElement>(host, '#notify-prefs-quiet-end')
    const urgentSwitch = mustQuery<HTMLButtonElement>(host, '#notify-prefs-urgent-bypass')
    const saveQuietBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-quiet-hours"]')
    const clearQuietBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="clear-quiet-hours"]')

    expect(tzSelect.value).toBe('Asia/Shanghai')
    expect(startSelect.value).toBe('22')
    expect(endSelect.value).toBe('7')
    expect(host.querySelector('[data-state="quiet-overnight-badge"]')).not.toBeNull()
    expect(endSelect.getAttribute('aria-invalid')).toBe('false')

    // 1) 起止同小时非法输入（11:00 – 11:00）-> 零 POST + aria-invalid="true" + 聚焦结束时间 + role="alert"
    fetchMock.mockClear()
    await act(async () => {
      setSelectValue(startSelect, '11')
      setSelectValue(endSelect, '11')
    })
    await act(async () => saveQuietBtn.click())
    await flushUi()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(endSelect.getAttribute('aria-invalid')).toBe('true')
    expect(endSelect.getAttribute('aria-describedby')).toContain('notify-prefs-quiet-error')
    expect(document.activeElement).toBe(endSelect)
    expect(mustQuery(host, '#notify-prefs-quiet-error').getAttribute('role')).toBe('alert')

    // 2) 修正为跨午夜 23:00 – 06:00，切换时区至 America/New_York 并切换紧急升级穿透开关 -> 保存并回读一致
    await act(async () => {
      setSelectValue(tzSelect, 'America/New_York')
      setSelectValue(startSelect, '23')
      setSelectValue(endSelect, '6')
      urgentSwitch.click()
    })
    expect(endSelect.getAttribute('aria-invalid')).toBe('false')
    expect(host.querySelector('[data-state="quiet-overnight-badge"]')).not.toBeNull()

    await act(async () => saveQuietBtn.click())
    await flushUi()

    const quietPostCalls = fetchMock.mock.calls.filter(([u, init]) => String(u).endsWith('/api/notifications/quiet-hours') && init?.method === 'POST')
    expect(quietPostCalls).toHaveLength(1)
    expect(JSON.parse(String(quietPostCalls[0]?.[1]?.body))).toEqual({ startHour: 23, endHour: 6 })
    expect(server.quietStartMinute).toBe(23 * 60)
    expect(server.quietEndMinute).toBe(6 * 60)
    expect(server.timeZone).toBe('America/New_York')
    expect(server.urgentBypass).toBe(false)
    expect(mustQuery(host, '[data-state="quiet-save-receipt"]').textContent?.trim()).toBeTruthy()

    // 3) 一键清除免打扰 -> POST { startHour: null, endHour: null } 并回读
    fetchMock.mockClear()
    await act(async () => clearQuietBtn.click())
    await flushUi()

    const clearPostCalls = fetchMock.mock.calls.filter(([u, init]) => String(u).endsWith('/api/notifications/quiet-hours') && init?.method === 'POST')
    expect(clearPostCalls).toHaveLength(1)
    expect(JSON.parse(String(clearPostCalls[0]?.[1]?.body))).toEqual({ startHour: null, endHour: null })
    expect(server.quietStartMinute).toBeNull()
    expect(server.quietEndMinute).toBeNull()
    expect(mustQuery(host, '[data-state="quiet-clear-receipt"]').textContent?.trim()).toBeTruthy()
  })

  it('8. 推送设备管理与 iPhone 网页推送引导（A06）：iOS Safari 四步引导自动展开、主屏打开授权、denied 恢复指引与设备二次确认停用', async () => {
    installApiRouter({ nextCursor: DEVICE_UUID_2 })
    const { NotifyPrefsWorkbench } = await loadRouteModule<NotifyPrefsWorkbenchModule>('notify-prefs-workbench.tsx')

    // 阶段 1：iPhone Safari 普通标签页（尚未添加到主屏幕 standalone=false）-> 自动展开 A06 四步引导卡并拦截直接弹窗
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(NotifyPrefsWorkbench, {
            locale: 'zh-CN',
            pushChannelConnected: true,
            permissionOverride: 'default',
            userAgentOverride:
              'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
            standaloneOverride: false,
          }),
        ),
      )
    })
    await flushUi()

    const guideCard = mustQuery<HTMLElement>(host, '#ios-a06-guide-card')
    expect(guideCard.hidden).toBe(false)
    const steps = guideCard.querySelectorAll<HTMLLIElement>('li[data-ios-step]')
    expect(steps).toHaveLength(4)
    expect(steps[0]?.getAttribute('data-step-status')).toBe('done')
    expect(steps[1]?.getAttribute('data-step-status')).toBe('current')
    expect(steps[2]?.getAttribute('data-step-status')).toBe('upcoming')
    expect(steps[3]?.getAttribute('data-step-status')).toBe('upcoming')

    const authPushBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="authorize-web-push"]')
    await act(async () => authPushBtn.click())
    await flushUi()
    expect(mustQuery(host, '[data-state="ios-requires-homescreen"]').textContent?.trim()).toBeTruthy()

    // 游标加载更多设备（?after=DEVICE_UUID_2）且全 DOM 绝不泄露任何 36 位 UUID
    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(2)
    const loadMoreBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="load-more-devices"]')
    await act(async () => loadMoreBtn.click())
    await flushUi()
    expect(host.querySelectorAll('[data-slot="push-device-item"]')).toHaveLength(3)
    expect(host.innerHTML).not.toMatch(RAW_UUID_REGEX)

    // 二次确认停用设备：点击触发打开 ConfirmDialog（未点确认不发 DELETE；点取消不发 DELETE；点确认才发 DELETE 并刷新）
    const revokeBtns = host.querySelectorAll<HTMLButtonElement>('button[data-action="request-revoke-device"]')
    expect(revokeBtns).toHaveLength(2)
    await act(async () => revokeBtns[0]?.click())
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    expect(dialog.innerHTML).not.toMatch(RAW_UUID_REGEX)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0)

    await act(async () => mustQuery<HTMLButtonElement>(dialog, 'button[data-action="cancel"]').click())
    await flushUi()
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0)

    await act(async () => host.querySelectorAll<HTMLButtonElement>('button[data-action="request-revoke-device"]')[0]?.click())
    await flushUi()
    const reopened = mustQuery<HTMLDialogElement>(host, 'dialog[open]')
    await act(async () => mustQuery<HTMLButtonElement>(reopened, 'button[data-action="confirm"]').click())
    await flushUi()

    const deleteCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
    expect(deleteCalls).toHaveLength(1)
    expect(String(deleteCalls[0]?.[0])).toBe(`/api/notifications/push-devices/${DEVICE_UUID_1}`)
    // 停用后第一台也变为 REVOKED，剩余可停用只剩第 2 台 EXPIRED
    expect(host.querySelectorAll('button[data-action="request-revoke-device"]')).toHaveLength(1)

    // 阶段 2：从 iOS 主屏幕图标打开（standalone=true）且点击授权后被浏览器拒绝（denied）-> 立即呈现清晰恢复指引卡
    const requestPermSpy = vi.fn<() => Promise<PushPermissionState>>().mockResolvedValue('denied')
    await act(async () => {
      root.render(
        withIntl(
          'en',
          h(NotifyPrefsWorkbench, {
            locale: 'en',
            pushChannelConnected: true,
            permissionOverride: 'default',
            userAgentOverride:
              'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
            standaloneOverride: true,
            onRequestPushPermission: requestPermSpy,
          }),
        ),
      )
    })
    await flushUi()

    const standaloneGuide = mustQuery<HTMLElement>(host, '#ios-a06-guide-card')
    const standaloneSteps = standaloneGuide.querySelectorAll<HTMLLIElement>('li[data-ios-step]')
    expect(standaloneSteps[2]?.getAttribute('data-step-status')).toBe('done')
    expect(standaloneSteps[3]?.getAttribute('data-step-status')).toBe('current')

    await act(async () => mustQuery<HTMLButtonElement>(host, 'button[data-action="authorize-web-push"]').click())
    await flushUi()

    expect(requestPermSpy).toHaveBeenCalledTimes(1)
    const deniedCard = mustQuery<HTMLElement>(host, '[data-state="push-permission-denied"]')
    expect(deniedCard.textContent?.trim()).toBeTruthy()
    expect(deniedCard.querySelectorAll('li').length).toBeGreaterThanOrEqual(3)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
