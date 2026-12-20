// @vitest-environment happy-dom
// INQ-NOTIFICATION-RECOVERY-MOUNT（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/inquiries/notification-recovery/** 完备性、纯同构模型零 'use client'、Tokens v2 零硬编码色值与全量交互控件 min-h-11；
// 2. 双语 messages.{zh-CN,en}.json 键集 100% 递归对称、英文零中文残留、全目录零内部规格/画框代号泄露；
// 3. 零失败投递自动隐身红线：当 failedCount === 0（仅含 delivered / queued 或空列表）时，shouldRenderRecoveryPanel === false，组件绝不渲染恢复操作面板；
// 4. 存在失败或退信记录（failed / bounced）时展示结构化恢复面板：按条列出失败收件人、状态、失败原因、重试次数与最近尝试时间（1440 桌面表格 + 390 移动卡片零溢出）；
// 5. 单条一键重发（POST /api/merchant/inquiries/[inquiryId]/deliveries/[deliveryId]/resend）与诚实队列回执（已重新加入发送队列）；
// 6. 指定备用收件邮箱重新投递：严格校验邮箱格式，拒绝空值或非法邮箱且 0 写请求发出，合法备用邮箱提交后返回诚实队列回执；
// 7. 邮件外发通道未接通（mailChannelConfigured: false 或 404/501/503）严格保持诚实只读降级态：禁用重发控件且绝不伪造“重发成功”回执；
// 8. 403 只读角色禁用重发与修改备用邮箱操作并展示权限说明；
// 9. 500 服务端异常保留用户输入的备用邮箱草稿并支持重试；
// 10. 防连点互斥锁：重发请求在途期间连续点击仅发出 1 次 POST 请求；
// 11. 36 位 UUID 在询盘编号、投递编号、失败原因、回执与错误摘要中全量脱敏；
// 12. RSC page.tsx / loading.tsx / error.tsx 路由边界与未开通本地演示租户守卫。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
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
const ROUTE_DIR = resolve(HERE, '../src/app/inquiries/notification-recovery')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const INQUIRY_UUID_A = '22222222-3333-4444-8555-666666666601'
const DELIVERY_UUID_OK = '33333333-4444-4555-8666-777777777701'
const DELIVERY_UUID_QUEUED = '33333333-4444-4555-8666-777777777702'
const DELIVERY_UUID_FAILED = '33333333-4444-4555-8666-777777777703'
const DELIVERY_UUID_BOUNCED = '33333333-4444-4555-8666-777777777704'
const UPSTREAM_TRACE_UUID = '99999999-8888-4777-8666-555555555599'

type DeliveryRecordStatus = 'delivered' | 'queued' | 'failed' | 'bounced'
type RecoveryActorRole = 'owner' | 'admin' | 'editor' | 'sales' | 'finance' | 'viewer'

interface NormalizedDeliveryRecord {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly status: DeliveryRecordStatus
  readonly targetEmail: string
  readonly channel: string
  readonly failureReason: string | null
  readonly retryCount: number
  readonly lastAttemptAtIso: string | null
  readonly lastAttemptAtDisplay: string
  readonly isRecoverableFailure: boolean
}

interface ParsedInquiryDeliveriesSnapshot {
  readonly inquiryId: string
  readonly inquiryShortRef: string
  readonly actorRole: RecoveryActorRole
  readonly canResend: boolean
  readonly mailChannelConfigured: boolean
  readonly records: readonly NormalizedDeliveryRecord[]
  readonly failedCount: number
  readonly deliveredCount: number
  readonly queuedCount: number
}

type FallbackEmailValidationResult = { readonly ok: true; readonly email: string } | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID_FORMAT' }

interface NotificationRecoveryModelModule {
  readonly INQUIRIES_LIST_ENDPOINT: string
  readonly buildInquiryDeliveriesEndpoint: (inquiryId: string) => string
  readonly buildDeliveryResendEndpoint: (inquiryId: string, deliveryId: string) => string
  readonly buildRecoveryScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly toShortEntityRef: (rawId: string, prefix?: 'INQ' | 'DLV' | 'QUE' | 'SCP' | 'REF') => string
  readonly normalizeDeliveryStatus: (raw: unknown) => DeliveryRecordStatus
  readonly countFailedDeliveries: (records: readonly Pick<NormalizedDeliveryRecord, 'status'>[]) => number
  readonly shouldRenderRecoveryPanel: (
    input: readonly Pick<NormalizedDeliveryRecord, 'status'>[] | { readonly failedCount: number } | null | undefined,
  ) => boolean
  readonly validateFallbackEmail: (raw: string) => FallbackEmailValidationResult
  readonly parseDeliveriesSnapshotPayload: (
    payload: unknown,
    fallbackInquiryId: string,
    options?: { readonly actorRole?: RecoveryActorRole; readonly forceMailChannelConfigured?: boolean },
  ) => ParsedInquiryDeliveriesSnapshot
}

interface InquiryNotificationRecoveryWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialInquiryId?: string | null
  readonly initialActorRole?: RecoveryActorRole
  readonly initialMailChannelConfigured?: boolean
  readonly initialSnapshot?: ParsedInquiryDeliveriesSnapshot | null
}

interface NotificationRecoveryWorkbenchModule {
  readonly InquiryNotificationRecoveryWorkbench: ComponentType<InquiryNotificationRecoveryWorkbenchProps>
}

interface NotificationRecoveryPageModule {
  readonly default: (props?: { readonly searchParams?: Promise<{ readonly inquiryId?: string | string[] }> }) => Promise<ReactNode>
}

interface NotificationRecoveryLoadingModule {
  readonly default: () => Promise<ReactNode> | ReactNode
}

interface NotificationRecoveryErrorModule {
  readonly default: ComponentType<{ readonly error: Error & { digest?: string }; readonly reset: () => void }>
}

async function loadRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function setInputValue(input: HTMLInputElement, nextValue: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    if (setter) setter.call(input, nextValue)
    else input.value = nextValue
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const FORBIDDEN_INTERNAL_CODES_RE =
  /\b(?:UI-CT-07|UI-DK-00|UI-DX-04|F04|B-008|HD-01|A3-15|A3-06|A3-04|B2-07|B2-05|B2-06|C9-04|C9-05|D2-0[1-9]|D2-1[0-2]|L09|L12|O11)\b|·\s*R[123]\b|[（(](?:R[123]|I1|O\d+)[）)]|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/

describe('INQ-NOTIFICATION-RECOVERY-MOUNT · 询盘通知投递失败恢复、重发与备用邮箱专页', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)

    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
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

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode): Promise<void> {
    activeLocale = locale
    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          {
            locale,
            messages: MESSAGES[locale],
            timeZone: 'UTC',
          },
          node,
        ),
      )
    })
    await flushMicrotasks()
  }

  it('1. 独占目录文件完备、纯同构模型不含 use client、Tokens v2 零硬编码色值且交互控件满足 min-h-11', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'notification-recovery-model.ts',
      'notification-recovery-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, rel)), `缺少必需文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'notification-recovery-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const allEntries = readdirSync(ROUTE_DIR).filter((name) => /\.(?:ts|tsx|json)$/.test(name))
    expect(allEntries.length).toBeGreaterThanOrEqual(7)

    for (const name of allEntries) {
      const content = readFileSync(join(ROUTE_DIR, name), 'utf8')
      expect(content, `${name} 严禁硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${name} 严禁 rgb/hsl 硬编码函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${name} 严禁 100vw 视口溢出写法`).not.toMatch(/\b100vw\b/)
      expect(content, `${name} 严禁任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${name} 严禁残留内部规格或画框代号`).not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)
    }

    const workbenchSrc = readFileSync(join(ROUTE_DIR, 'notification-recovery-workbench.tsx'), 'utf8')
    expect(workbenchSrc).toContain('min-h-11')
    expect(workbenchSrc).toContain('overflow-x-auto')
  })

  it('2. messages.zh-CN.json 与 messages.en.json 键结构 100% 递归对称、英文零中文残留且零内部编号泄露', () => {
    const zhPath = join(ROUTE_DIR, 'messages.zh-CN.json')
    const enPath = join(ROUTE_DIR, 'messages.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).length).toBeGreaterThan(20)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 不得泄露内部编号`).not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不得包含中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 不得泄露内部编号`).not.toMatch(FORBIDDEN_INTERNAL_CODES_RE)
    }
  })

  it('3. 核心红线：当没有任何失败或退信投递记录（failedCount === 0）时，shouldRenderRecoveryPanel === false 且绝对不渲染恢复操作面板', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    const healthySnapshot = model.parseDeliveriesSnapshotPayload(
      {
        ok: true,
        data: {
          inquiryId: INQUIRY_UUID_A,
          mailChannelConfigured: true,
          actorRole: 'admin',
          items: [
            {
              id: DELIVERY_UUID_OK,
              status: 'delivered',
              targetEmail: 'sales-lead@merchant-export.com',
              channel: 'EMAIL',
              failureReason: null,
              retryCount: 1,
              lastAttemptAtIso: '2026-12-17T08:15:00.000Z',
            },
            {
              id: DELIVERY_UUID_QUEUED,
              status: 'queued',
              targetEmail: 'presales@merchant-export.com',
              channel: 'EMAIL',
              failureReason: null,
              retryCount: 0,
              lastAttemptAtIso: '2026-12-17T08:16:00.000Z',
            },
          ],
        },
      },
      INQUIRY_UUID_A,
    )

    expect(healthySnapshot.failedCount).toBe(0)
    expect(healthySnapshot.deliveredCount).toBe(1)
    expect(healthySnapshot.queuedCount).toBe(1)
    expect(model.shouldRenderRecoveryPanel(healthySnapshot)).toBe(false)
    expect(model.shouldRenderRecoveryPanel(healthySnapshot.records)).toBe(false)
    expect(model.shouldRenderRecoveryPanel([])).toBe(false)

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: healthySnapshot,
      }),
    )

    // 绝对不渲染恢复操作面板、重发按钮与备用邮箱输入框
    expect(host.querySelector('[data-recovery-panel="active"]')).toBeNull()
    expect(host.querySelector('[data-recovery-action="resend-original"]')).toBeNull()
    expect(host.querySelector('[data-recovery-action="resend-fallback"]')).toBeNull()
    expect(host.querySelector('input[data-recovery-input="fallback-email"]')).toBeNull()

    // 正常展示无失败健康状态卡与投递记录明细
    expect(host.querySelector('[data-recovery-healthy="true"]')).not.toBeNull()
    expect(host.textContent).toContain('sales-lead@merchant-export.com')
    expect(host.textContent).toContain('presales@merchant-export.com')
  })

  it('4. 存在失败或退信投递时展示结构化恢复面板：按条列出失败收件人、失败原因、重试次数与双视口表格/卡片', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        data: {
          inquiryId: INQUIRY_UUID_A,
          mailChannelConfigured: true,
          actorRole: 'owner',
          items: [
            {
              id: DELIVERY_UUID_OK,
              status: 'DELIVERED',
              recipient: 'archive@merchant-export.com',
              channel: 'EMAIL',
              attempts: 1,
              deliveredAtIso: '2026-12-17T09:00:00.000Z',
            },
            {
              id: DELIVERY_UUID_FAILED,
              status: 'failed',
              targetEmail: 'timeout-box@merchant-export.com',
              channel: 'EMAIL',
              failureReason: 'SMTP 421 upstream relay timed out',
              retryCount: 2,
              lastAttemptAtIso: '2026-12-17T09:10:00.000Z',
            },
            {
              id: DELIVERY_UUID_BOUNCED,
              status: 'bounced',
              targetEmail: 'retired-rep@merchant-export.com',
              channel: 'EMAIL',
              failureReason: '550 5.1.1 recipient mailbox does not exist',
              retryCount: 3,
              lastAttemptAtIso: '2026-12-17T09:12:00.000Z',
            },
          ],
        },
      }),
    )

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
      }),
    )

    expect(fetchMock).toHaveBeenCalledWith(model.buildInquiryDeliveriesEndpoint(INQUIRY_UUID_A), expect.any(Object))

    const panel = host.querySelector('[data-recovery-panel="active"]')
    expect(panel).not.toBeNull()
    expect(host.querySelector('[data-recovery-healthy="true"]')).toBeNull()

    const recoveryItems = host.querySelectorAll('[data-recovery-item]')
    expect(recoveryItems.length).toBe(2)

    const panelText = panel?.textContent ?? ''
    expect(panelText).toContain('timeout-box@merchant-export.com')
    expect(panelText).toContain('SMTP 421 upstream relay timed out')
    expect(panelText).toContain('retired-rep@merchant-export.com')
    expect(panelText).toContain('550 5.1.1 recipient mailbox does not exist')
    expect(panelText).not.toContain('archive@merchant-export.com')

    // 1440 桌面语义化表格（带 scope="col"）与 390 移动卡片同时具备响应式结构
    const desktopTable = host.querySelector('table')
    expect(desktopTable).not.toBeNull()
    expect(host.querySelectorAll('th[scope="col"]').length).toBeGreaterThanOrEqual(5)
    expect(host.querySelectorAll('[data-delivery-mobile-card]').length).toBe(3)
  })

  it('5. 单条一键重发成功：请求 POST .../deliveries/[deliveryId]/resend 并返回诚实队列回执，归零后自动收起恢复面板', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    const initialSnapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'sales',
        items: [
          {
            id: DELIVERY_UUID_FAILED,
            status: 'failed',
            targetEmail: 'sales-team@merchant-export.com',
            channel: 'EMAIL',
            failureReason: 'Temporary TLS handshake reset',
            retryCount: 1,
            lastAttemptAtIso: '2026-12-17T10:00:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        data: {
          deliveryId: DELIVERY_UUID_FAILED,
          queueJobId: UPSTREAM_TRACE_UUID,
          status: 'queued',
          targetEmail: 'sales-team@merchant-export.com',
          retryCount: 2,
          queuedAtIso: '2026-12-17T10:05:00.000Z',
        },
      }),
    )

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot,
      }),
    )

    const resendBtn = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-original"]')
    expect(resendBtn).not.toBeNull()
    expect(resendBtn?.className).toContain('min-h-11')

    await act(async () => {
      resendBtn?.click()
    })
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(calledUrl).toBe(`/api/merchant/inquiries/${INQUIRY_UUID_A}/deliveries/${DELIVERY_UUID_FAILED}/resend`)
    expect(calledInit.method).toBe('POST')
    expect(JSON.parse(String(calledInit.body))).toEqual({ mode: 'original' })

    // 诚实队列回执展示“已重新加入发送队列”，且当失败数归零后恢复操作面板自动隐身
    const receipt = host.querySelector('[data-recovery-receipt="queued"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.getAttribute('role')).toBe('status')
    expect(receipt?.textContent).toContain('队列')
    expect(receipt?.textContent).toContain('sales-team@merchant-export.com')
    expect(host.querySelector('[data-recovery-panel="active"]')).toBeNull()
  })

  it('6. 备用收件邮箱严格格式校验：空值与非法邮箱 0 写请求拦截并播报无障碍错误，合法备用邮箱准确重发入队', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    expect(model.validateFallbackEmail('   ')).toEqual({ ok: false, reason: 'EMPTY' })
    expect(model.validateFallbackEmail('invalid-email')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })
    expect(model.validateFallbackEmail('missing-tld@domain')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })
    expect(model.validateFallbackEmail('bad..dots@example.com')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })
    expect(model.validateFallbackEmail('backup-desk@merchant-export.com')).toEqual({
      ok: true,
      email: 'backup-desk@merchant-export.com',
    })

    const initialSnapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'admin',
        items: [
          {
            id: DELIVERY_UUID_BOUNCED,
            status: 'bounced',
            targetEmail: 'bounced-user@merchant-export.com',
            channel: 'EMAIL',
            failureReason: '550 Hard bounce',
            retryCount: 1,
            lastAttemptAtIso: '2026-12-17T10:20:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot,
      }),
    )

    const fallbackInput = host.querySelector<HTMLInputElement>('input[data-recovery-input="fallback-email"]')
    const fallbackBtn = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-fallback"]')
    expect(fallbackInput).not.toBeNull()
    expect(fallbackBtn).not.toBeNull()
    expect(fallbackInput?.className).toContain('min-h-11')
    expect(fallbackBtn?.className).toContain('min-h-11')

    // 交互前不提前挂 aria-invalid
    expect(fallbackInput?.getAttribute('aria-invalid')).toBeNull()

    // 空值提交 -> 0 请求 + EMPTY 错误
    await act(async () => {
      fallbackBtn?.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fallbackInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-recovery-field-error="EMPTY"]')?.getAttribute('role')).toBe('alert')

    // 非法邮箱格式提交 -> 0 请求 + INVALID_FORMAT 错误
    if (fallbackInput) await setInputValue(fallbackInput, 'not-an-email@bad')
    await act(async () => {
      fallbackBtn?.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fallbackInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-recovery-field-error="INVALID_FORMAT"]')?.getAttribute('role')).toBe('alert')

    // 输入合法备用邮箱 -> 发出 POST 请求并返回诚实队列回执
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        data: {
          deliveryId: DELIVERY_UUID_BOUNCED,
          status: 'queued',
          targetEmail: 'duty-backup@merchant-export.com',
          retryCount: 2,
        },
      }),
    )

    if (fallbackInput) await setInputValue(fallbackInput, 'duty-backup@merchant-export.com')
    expect(fallbackInput?.getAttribute('aria-invalid')).toBeNull()

    await act(async () => {
      fallbackBtn?.click()
    })
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(calledUrl).toBe(`/api/merchant/inquiries/${INQUIRY_UUID_A}/deliveries/${DELIVERY_UUID_BOUNCED}/resend`)
    expect(JSON.parse(String(calledInit.body))).toEqual({
      mode: 'fallback',
      fallbackEmail: 'duty-backup@merchant-export.com',
    })

    const receipt = host.querySelector('[data-recovery-receipt="queued"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent).toContain('duty-backup@merchant-export.com')
  })

  it('7. 邮件通道未接通（mailChannelConfigured: false 及 501/503）严格保持诚实只读降级态，严禁伪造重发成功回执', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    // 场景 A：初始快照显式声明 mailChannelConfigured: false
    const unconfiguredSnapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: false,
        actorRole: 'owner',
        items: [
          {
            id: DELIVERY_UUID_FAILED,
            status: 'failed',
            targetEmail: 'ops@merchant-export.com',
            channel: 'EMAIL',
            failureReason: 'Outbound SMTP relay not configured',
            retryCount: 0,
            lastAttemptAtIso: '2026-12-17T11:00:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: unconfiguredSnapshot,
      }),
    )

    expect(host.querySelector('[data-mail-channel-state="unconfigured"]')).not.toBeNull()
    const origBtnA = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-original"]')
    const fbBtnA = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-fallback"]')
    const fbInputA = host.querySelector<HTMLInputElement>('input[data-recovery-input="fallback-email"]')
    expect(origBtnA?.disabled).toBe(true)
    expect(fbBtnA?.disabled).toBe(true)
    expect(fbInputA?.disabled).toBe(true)
    expect(host.querySelector('[data-recovery-receipt="queued"]')).toBeNull()

    // 场景 B：初始看似可点，但重发接口返回 503 通道未接通 -> 自动切换为诚实只读降级态且绝不伪造成功队列回执
    const liveSnapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'owner',
        items: [
          {
            id: DELIVERY_UUID_FAILED,
            status: 'failed',
            targetEmail: 'ops@merchant-export.com',
            channel: 'EMAIL',
            failureReason: 'Provider unavailable',
            retryCount: 1,
            lastAttemptAtIso: '2026-12-17T11:05:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: false, error: { code: 'service_unavailable', message: 'Mail transport not connected' } }, 503))

    await mountWithIntl(
      'en',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'en',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: liveSnapshot,
      }),
    )

    const origBtnB = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-original"]')
    expect(origBtnB?.disabled).toBe(false)

    await act(async () => {
      origBtnB?.click()
    })
    await flushMicrotasks()

    expect(host.querySelector('[data-mail-channel-state="unconfigured"]')).not.toBeNull()
    expect(host.querySelector('[data-recovery-receipt="queued"]')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-original"]')?.disabled).toBe(true)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('8. 403 只读角色权限边界：禁用重发与修改备用邮箱操作并展示清晰权限说明', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    const viewerSnapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'viewer',
        items: [
          {
            id: DELIVERY_UUID_FAILED,
            status: 'failed',
            targetEmail: 'sales@merchant-export.com',
            channel: 'EMAIL',
            failureReason: 'Connection refused',
            retryCount: 1,
            lastAttemptAtIso: '2026-12-17T11:20:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    expect(viewerSnapshot.canResend).toBe(false)

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: viewerSnapshot,
      }),
    )

    expect(host.querySelector('[data-permission-state="readonly"]')).not.toBeNull()
    const origBtn = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-original"]')
    const fbBtn = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-fallback"]')
    const fbInput = host.querySelector<HTMLInputElement>('input[data-recovery-input="fallback-email"]')
    expect(origBtn?.disabled).toBe(true)
    expect(fbBtn?.disabled).toBe(true)
    expect(fbInput?.disabled).toBe(true)

    await act(async () => {
      origBtn?.click()
      fbBtn?.click()
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('9. 500 服务端错误保留用户已输入的备用收件邮箱草稿，且支持原地重试直至入队成功', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    const snapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'admin',
        items: [
          {
            id: DELIVERY_UUID_BOUNCED,
            status: 'bounced',
            targetEmail: 'old-box@merchant-export.com',
            channel: 'EMAIL',
            failureReason: '550 Mailbox disabled',
            retryCount: 2,
            lastAttemptAtIso: '2026-12-17T11:30:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: false, error: { code: 'internal_error', message: 'Queue broker timeout' } }, 500)).mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        data: {
          deliveryId: DELIVERY_UUID_BOUNCED,
          status: 'queued',
          targetEmail: 'rescue-inbox@merchant-export.com',
          retryCount: 3,
        },
      }),
    )

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: snapshot,
      }),
    )

    const fbInput = host.querySelector<HTMLInputElement>('input[data-recovery-input="fallback-email"]')
    const fbBtn = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-fallback"]')
    expect(fbInput).not.toBeNull()
    if (fbInput) await setInputValue(fbInput, 'rescue-inbox@merchant-export.com')

    // 第一次提交遭遇 500 -> 报错但完整保留用户输入的备用邮箱
    await act(async () => {
      fbBtn?.click()
    })
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const errAlert = host.querySelector('[data-recovery-error="resend-failed"]')
    expect(errAlert).not.toBeNull()
    expect(errAlert?.getAttribute('role')).toBe('alert')
    expect(host.querySelector('[data-recovery-receipt="queued"]')).toBeNull()
    expect(host.querySelector<HTMLInputElement>('input[data-recovery-input="fallback-email"]')?.value).toBe('rescue-inbox@merchant-export.com')

    // 原地再次点击重试 -> 成功加入发送队列
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-fallback"]')?.click()
    })
    await flushMicrotasks()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-recovery-receipt="queued"]')).not.toBeNull()
    expect(host.querySelector('[data-recovery-error="resend-failed"]')).toBeNull()
  })

  it('10. 防连点互斥锁：在途重发期间连续多次点击仅发出 1 次 POST 请求', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    const snapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'admin',
        items: [
          {
            id: DELIVERY_UUID_FAILED,
            status: 'failed',
            targetEmail: 'mutex-check@merchant-export.com',
            channel: 'EMAIL',
            failureReason: 'Transient network drop',
            retryCount: 1,
            lastAttemptAtIso: '2026-12-17T11:40:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    let resolveInFlight: ((res: Response) => void) | undefined
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolvePromise) => {
          resolveInFlight = resolvePromise
        }),
    )

    await mountWithIntl(
      'zh-CN',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'zh-CN',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: snapshot,
      }),
    )

    const resendBtn = host.querySelector<HTMLButtonElement>('button[data-recovery-action="resend-original"]')
    expect(resendBtn).not.toBeNull()

    await act(async () => {
      resendBtn?.click()
      resendBtn?.click()
      resendBtn?.click()
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(resendBtn?.disabled).toBe(true)
    expect(resendBtn?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveInFlight?.(
        jsonResponse({
          ok: true,
          data: {
            deliveryId: DELIVERY_UUID_FAILED,
            status: 'queued',
            targetEmail: 'mutex-check@merchant-export.com',
            retryCount: 2,
          },
        }),
      )
    })
    await flushMicrotasks()

    expect(host.querySelector('[data-recovery-receipt="queued"]')).not.toBeNull()
  })

  it('11. 36 位 UUID 全量脱敏：询盘 ID、投递 ID 与失败原因内嵌 UUID 在 DOM 中零明文泄露', async () => {
    const model = await loadRouteModule<NotificationRecoveryModelModule>('notification-recovery-model.ts')
    const { InquiryNotificationRecoveryWorkbench } = await loadRouteModule<NotificationRecoveryWorkbenchModule>('notification-recovery-workbench.tsx')

    expect(model.containsRawUuid(INQUIRY_UUID_A)).toBe(true)
    expect(model.containsRawUuid(model.toShortEntityRef(INQUIRY_UUID_A, 'INQ'))).toBe(false)
    expect(model.containsRawUuid(model.redactRawUuids(`trace=${UPSTREAM_TRACE_UUID}`))).toBe(false)

    const leakySnapshot = model.parseDeliveriesSnapshotPayload(
      {
        inquiryId: INQUIRY_UUID_A,
        mailChannelConfigured: true,
        actorRole: 'owner',
        items: [
          {
            id: DELIVERY_UUID_FAILED,
            status: 'failed',
            targetEmail: 'audit@merchant-export.com',
            channel: 'EMAIL',
            failureReason: `Upstream session ${UPSTREAM_TRACE_UUID} rejected by gateway`,
            retryCount: 2,
            lastAttemptAtIso: '2026-12-17T11:45:00.000Z',
          },
        ],
      },
      INQUIRY_UUID_A,
    )

    await mountWithIntl(
      'en',
      h(InquiryNotificationRecoveryWorkbench, {
        locale: 'en',
        initialInquiryId: INQUIRY_UUID_A,
        initialSnapshot: leakySnapshot,
      }),
    )

    const renderedText = host.textContent ?? ''
    expect(renderedText).not.toMatch(RAW_UUID_RE)
    expect(renderedText).not.toContain(INQUIRY_UUID_A)
    expect(renderedText).not.toContain(DELIVERY_UUID_FAILED)
    expect(renderedText).not.toContain(UPSTREAM_TRACE_UUID)
    expect(renderedText).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('12. RSC page.tsx / loading.tsx / error.tsx 路由边界满足无障碍、重试闭环与演示租户守卫', async () => {
    const pageMod = await loadRouteModule<NotificationRecoveryPageModule>('page.tsx')
    const loadingMod = await loadRouteModule<NotificationRecoveryLoadingModule>('loading.tsx')
    const errorMod = await loadRouteModule<NotificationRecoveryErrorModule>('error.tsx')

    // loading.tsx：具备 aria-busy="true"、motion-reduce:animate-none 且无重复 <main>
    const loadingNode = await loadingMod.default()
    await mountWithIntl('zh-CN', loadingNode)
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx：具备 role="alert"、>=44px 重试按钮调用 reset() 且不泄露堆栈/数据库凭据/UUID
    const resetSpy = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://user:secret@db/prod inquiry=${INQUIRY_UUID_A}`), {
      digest: `ERR_${UPSTREAM_TRACE_UUID}`,
      stack: 'Error: secret-frame at /srv/internal/mailer.ts:19:4',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('secret-frame')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => {
      retryBtn?.click()
    })
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // page.tsx：未开通本地演示会话渲染 LocalDemoNotice 而不发起业务 fetch
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoPageNode = await pageMod.default({ searchParams: Promise.resolve({ inquiryId: INQUIRY_UUID_A }) })
    await mountWithIntl('zh-CN', demoPageNode)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
