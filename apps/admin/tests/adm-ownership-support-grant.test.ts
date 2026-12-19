// @vitest-environment happy-dom
// ADM-OWNERSHIP-SUPPORT-GRANT 独立验收锁测（J2-03 TDD 先行 · UI-AU-10 / P1）：
// 1. 独占路径与架构边界：apps/admin/src/app/settings/ownership/** 齐全（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 纯 RSC 模型 ownership-support-model.ts、ownership-support-workbench.tsx、ownership-transfer-panel.tsx、support-grant-panel.tsx、messages.zh-CN.json、messages.en.json）；
// 2. Tokens v2、MWG 无障碍结构与双语卫生：零硬编码 hex/rgb/hsl 色值、零原始 Tailwind 色板类、零 <ul> 包裹 checkbox/radio、zh-CN/en 键集 100% 对称、英文零中文残留、零内部代号与模拟调试字样；
// 3. 路由加载与错误边界：loading.tsx 渲染 aria-busy 骨架屏与 motion-reduce，error.tsx 渲染 role="alert" + min-h-11 重试按钮且零敏感堆栈泄露；
// 4. 纯领域模型：36 位 UUID 脱敏（MBR/TRF/SUP/TKT-XXXXXX）、仅 OWNER 可发起转让守卫、风险勾选守卫、客服授权时长严格 <= 120 分钟与范围锁定 READ_ONLY 强校验、倒计时格式化与到期自动转 NO_ACCESS；
// 5. 页面会话与本地未开通演示守卫：page.tsx 调用 requireSession() + isUnprovisionedLocalDemoSession() -> LocalDemoNotice，正式态接入 AppShell，390px 零横向溢出（min-w-0，零 100vw），全 DOM 零 36 位 UUID 泄漏；
// 6. 非所有者无权态：非 OWNER 角色或服务端 403 明确展示无权提示并隐藏转让发起表单，绝不发 POST /api/ownership-transfers；
// 7. 所有权转让与 24 小时冷静期（Access/transfer + OX01）：未选接收人/未勾风险声明阻止弹窗，StepUpDialog 未通过 6 位 TOTP 再验证绝不发 POST /api/ownership-transfers；成功后展示 aria-live="polite" 24h 倒计时与“冷静期内接收人尚未获得所有者权限，双方需确认”守卫，支持 DELETE /api/ownership-transfers 一键撤销；
// 8. 后端未接通诚实降级（404/501）：诚实提示接口未连接，绝不伪造已进入 24h 冷静期或已激活客服访问；
// 9. 客服临时只读授权（supportgrant / grantlive / noaccess / OX11）：超出 120 分钟强拦截零发请求；生效后顶部常驻状态条“支持人员正在只读查看（剩余倒计时）”+ DELETE /api/support-grants 一键立即收回；收回或到期立即切换为 noaccess 回执态；含 OX11 违规/滥用举报指引链接（/settings/tickets 与 /report）；
// 10. 英文（en）全态零中文残留、503 故障隔离一键重试恢复与全交互控件 min-h-11（>=44px）核验。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { ToastProvider } from '@/components/ui/toast-viewport'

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
const OWNERSHIP_DIR = resolve(HERE, '../src/app/settings/ownership')

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const BASE_NOW_ISO = '2026-12-16T09:00:00.000Z'
const RAW_TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const RAW_OWNER_UUID = '22222222-3333-4444-8555-666666666666'
const RAW_CANDIDATE_1_UUID = '33333333-4444-4555-8666-777777777777'
const RAW_CANDIDATE_2_UUID = '44444444-5555-4666-8777-888888888888'
const RAW_TRANSFER_UUID = '55555555-6666-4777-8888-999999999999'
const RAW_GRANT_UUID = '66666666-7777-4888-8999-aaaaaaaaaaaa'
const RAW_TICKET_UUID = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const RAW_STAFF_UUID = '88888888-9999-4aaa-8bbb-cccccccccccc'

type WorkspaceActorRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'READ_ONLY'
type SupportGrantLifecycleState = 'IDLE' | 'LIVE' | 'NO_ACCESS'

interface TransferCandidateMember {
  readonly code: string
  readonly memberId: string
  readonly displayName: string
  readonly email: string
  readonly role: WorkspaceActorRole
  readonly isSelf: boolean
}

interface ActiveOwnershipTransfer {
  readonly code: string
  readonly transferId: string
  readonly status: 'PENDING' | 'COOLING_OFF'
  readonly recipientCode: string
  readonly recipientName: string
  readonly recipientEmail: string
  readonly fromConfirmed: boolean
  readonly toConfirmed: boolean
  readonly coolingOffStartedAt: string
  readonly coolingOffUntil: string
}

interface ActiveSupportGrant {
  readonly code: string
  readonly grantId: string
  readonly accessMode: 'READ_ONLY'
  readonly durationMinutes: number
  readonly approvedAt: string
  readonly expiresAt: string
  readonly ticketCode: string | null
  readonly staffLabel: string
}

interface EndedSupportGrantReceipt {
  readonly code: string
  readonly reason: 'REVOKED' | 'EXPIRED'
  readonly endedAt: string
  readonly ticketCode: string | null
}

interface OwnershipSupportSnapshot {
  readonly accountRef: string
  readonly workspaceRef: string
  readonly actorRole: WorkspaceActorRole
  readonly ownershipBackendConnected: boolean
  readonly candidates: readonly TransferCandidateMember[]
  readonly activeTransfer: ActiveOwnershipTransfer | null
  readonly supportBackendConnected: boolean
  readonly supportLifecycle: SupportGrantLifecycleState
  readonly activeGrant: ActiveSupportGrant | null
  readonly endedGrant: EndedSupportGrantReceipt | null
}

interface OwnershipSupportModelModule {
  readonly OWNERSHIP_COOLING_OFF_HOURS: number
  readonly MAX_SUPPORT_GRANT_MINUTES: number
  readonly SUPPORT_DURATION_PRESETS: readonly number[]
  readonly SUPPORT_ACCESS_SCOPE: 'READ_ONLY'
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, fallbackPrefix?: string) => string
  readonly canManageOwnershipTransfer: (actorRole: WorkspaceActorRole) => boolean
  readonly validateTransferInitiation: (input: {
    actorRole: WorkspaceActorRole
    selectedCandidateCode: string
    candidates: readonly TransferCandidateMember[]
    riskAccepted: boolean
  }) =>
    | { ok: true; candidate: TransferCandidateMember }
    | { ok: false; errorCode: 'NOT_OWNER' | 'RECIPIENT_REQUIRED' | 'INVALID_RECIPIENT' | 'RISK_NOT_ACCEPTED' }
  readonly validateSupportGrantInitiation: (input: {
    durationMinutes: number
    accessMode: string
  }) =>
    | { ok: true; durationMinutes: number; accessMode: 'READ_ONLY' }
    | { ok: false; errorCode: 'INVALID_DURATION' | 'DURATION_EXCEEDS_MAX' | 'SCOPE_MUST_BE_READ_ONLY' }
  readonly computeRemainingMs: (targetIso: string | null | undefined, nowMs?: number) => number
  readonly formatCountdown: (remainingMs: number, locale: EnabledAdminLocale) => string
  readonly buildDefaultOwnershipSupportSnapshot: (input?: {
    rawTenantId?: string
    rawUserId?: string
    actorRole?: WorkspaceActorRole
  }) => OwnershipSupportSnapshot
  readonly normalizeMembersCandidatesPayload: (
    raw: unknown,
    currentUserId?: string,
  ) => { ok: true; actorRole?: WorkspaceActorRole; candidates: readonly TransferCandidateMember[] } | { ok: false }
  readonly normalizeOwnershipStatePayload: (
    raw: unknown,
    nowIso?: string,
  ) =>
    | {
        ok: true
        actorRole?: WorkspaceActorRole
        candidates?: readonly TransferCandidateMember[]
        activeTransfer: ActiveOwnershipTransfer | null
      }
    | { ok: false }
  readonly normalizeSupportGrantsPayload: (
    raw: unknown,
    nowMs?: number,
  ) =>
    | {
        ok: true
        lifecycle: SupportGrantLifecycleState
        activeGrant: ActiveSupportGrant | null
        endedGrant: EndedSupportGrantReceipt | null
      }
    | { ok: false }
  readonly expireSupportGrantIfNeeded: (snapshot: OwnershipSupportSnapshot, nowMs: number) => OwnershipSupportSnapshot
}

interface WorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialSnapshot?: OwnershipSupportSnapshot
  readonly autoFetch?: boolean
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface OwnershipPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

async function loadOwnershipModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(OWNERSHIP_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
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
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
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
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('ADM-OWNERSHIP-SUPPORT-GRANT · /settings/ownership 所有权转让 24h 冷静期与客服只读授权工作台（UI-AU-10）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(BASE_NOW_ISO))
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: RAW_TENANT_UUID,
      userId: RAW_OWNER_UUID,
    })
    demoGuardMock.mockReset().mockResolvedValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function mountWithProviders(locale: EnabledAdminLocale, node: ReactNode) {
    const toastProps = { locale, children: node }
    const intlProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: h(ToastProvider, toastProps) }
    await act(async () => root.render(h(NextIntlClientProvider, intlProps)))
    await flushUi()
  }

  it('1. 独占路径文件完备、RSC 纯模型无 use client、Tokens v2 零硬编码色值、无 <ul> 包裹单复选框且双语字典 100% 对称', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'ownership-support-model.ts',
      'ownership-support-workbench.tsx',
      'ownership-transfer-panel.tsx',
      'support-grant-panel.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      expect(existsSync(join(OWNERSHIP_DIR, rel)), `缺少文件 ${rel}`).toBe(true)
    }

    const modelSrc = readFileSync(join(OWNERSHIP_DIR, 'ownership-support-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const pageSrc = readFileSync(join(OWNERSHIP_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(join(OWNERSHIP_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const transferPanelSrc = readFileSync(join(OWNERSHIP_DIR, 'ownership-transfer-panel.tsx'), 'utf8')
    expect(transferPanelSrc).toContain('StepUpDialog')

    const nonTokenPalettePattern =
      /\b(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+\b/
    for (const entry of readdirSync(OWNERSHIP_DIR)) {
      if (!/\.(?:ts|tsx|json)$/.test(entry)) continue
      const rawContent = readFileSync(join(OWNERSHIP_DIR, entry), 'utf8')
      const codeOnly = entry.endsWith('.json') ? rawContent : stripComments(rawContent)
      expect(codeOnly, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(codeOnly, `${entry} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(codeOnly, `${entry} 禁止非 Tokens v2 原始色板类`).not.toMatch(nonTokenPalettePattern)
      expect(codeOnly, `${entry} 禁止 100vw 导致 390px 横向溢出`).not.toContain('100vw')
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(OWNERSHIP_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(OWNERSHIP_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(55)

    const forbiddenLeak = /\b(?:UI-AU-10|ADM-OWNERSHIP-SUPPORT-GRANT|OX01|OX11|A2-04|A2-08|C10|F01|0110)\b|原型|模拟|不展示写死假数|prototype/i
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不可为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部代号或调试字样`).not.toMatch(forbiddenLeak)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不可为空`).not.toBe('')
      expect(val, `en#${key} 英文文案不可残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部代号或调试字样`).not.toMatch(forbiddenLeak)
    }
  })

  it.each(['zh-CN', 'en'] as const)('2. %s · loading.tsx 与 error.tsx 路由边界满足无障碍、重试闭环与零敏感堆栈泄露', async (locale) => {
    const loadingMod = await loadOwnershipModule<{ default: ComponentType }>('loading.tsx')
    await mountWithProviders(locale, h(loadingMod.default))

    const loadingEl = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadOwnershipModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://owner:secret@db.internal/tenancy SELECT * FROM ownership_transfer'), {
      digest: 'DIGEST_OWNERSHIP_500',
      stack: 'Error: internal-frame\n    at /srv/app/settings/ownership.ts:74:9',
    })
    await mountWithProviders(locale, h(errorMod.default, { error: leakyErr, reset }))

    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    const errText = host.textContent ?? ''
    expect(errText).not.toContain('postgres://')
    expect(errText).not.toContain('SELECT * FROM ownership_transfer')
    expect(errText).not.toContain('/srv/app/settings')
    if (locale === 'en') {
      expect(errText).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. ownership-support-model 纯函数严格执行 UUID 脱敏、仅所有者守卫、<=120 分钟只读强校验与到期状态流转', async () => {
    const model = await loadOwnershipModule<OwnershipSupportModelModule>('ownership-support-model.ts')

    expect(model.OWNERSHIP_COOLING_OFF_HOURS).toBe(24)
    expect(model.MAX_SUPPORT_GRANT_MINUTES).toBe(120)
    expect(model.SUPPORT_DURATION_PRESETS).toEqual([30, 60, 120])
    expect(model.SUPPORT_ACCESS_SCOPE).toBe('READ_ONLY')

    expect(model.containsRawUuid(`grant-${RAW_GRANT_UUID}`)).toBe(true)
    const redacted = model.redactRawUuid(`Support ${RAW_GRANT_UUID}`, 'SUP')
    expect(model.containsRawUuid(redacted)).toBe(false)
    expect(redacted).toMatch(/SUP-[A-Z0-9]{6}/)

    expect(model.canManageOwnershipTransfer('OWNER')).toBe(true)
    expect(model.canManageOwnershipTransfer('ADMIN')).toBe(false)
    expect(model.canManageOwnershipTransfer('READ_ONLY')).toBe(false)

    const membersRes = model.normalizeMembersCandidatesPayload(
      {
        actorRole: 'OWNER',
        members: [
          { id: RAW_OWNER_UUID, displayName: 'Current Owner', email: 'owner@acme.test', role: 'OWNER', isSelf: true },
          {
            id: RAW_CANDIDATE_1_UUID,
            displayName: `Lin Mei ${RAW_CANDIDATE_1_UUID}`,
            email: 'lin.mei@acme.test',
            role: 'ADMIN',
            status: 'ACTIVE',
          },
          {
            id: RAW_CANDIDATE_2_UUID,
            displayName: 'Suspended User',
            email: 'suspended@acme.test',
            role: 'SALES',
            status: 'REMOVED',
          },
        ],
      },
      RAW_OWNER_UUID,
    )
    expect(membersRes.ok).toBe(true)
    if (membersRes.ok) {
      expect(membersRes.candidates).toHaveLength(1)
      const target = membersRes.candidates[0]
      expect(target?.code).toMatch(/^MBR-[A-Z0-9]{6}$/)
      expect(UUID_RE.test(target?.displayName ?? '')).toBe(false)

      expect(
        model.validateTransferInitiation({
          actorRole: 'ADMIN',
          selectedCandidateCode: target?.code ?? '',
          candidates: membersRes.candidates,
          riskAccepted: true,
        }),
      ).toEqual({ ok: false, errorCode: 'NOT_OWNER' })

      expect(
        model.validateTransferInitiation({
          actorRole: 'OWNER',
          selectedCandidateCode: '',
          candidates: membersRes.candidates,
          riskAccepted: true,
        }),
      ).toEqual({ ok: false, errorCode: 'RECIPIENT_REQUIRED' })

      expect(
        model.validateTransferInitiation({
          actorRole: 'OWNER',
          selectedCandidateCode: target?.code ?? '',
          candidates: membersRes.candidates,
          riskAccepted: false,
        }),
      ).toEqual({ ok: false, errorCode: 'RISK_NOT_ACCEPTED' })

      const validInit = model.validateTransferInitiation({
        actorRole: 'OWNER',
        selectedCandidateCode: target?.code ?? '',
        candidates: membersRes.candidates,
        riskAccepted: true,
      })
      expect(validInit.ok).toBe(true)
    }

    expect(model.validateSupportGrantInitiation({ durationMinutes: 30, accessMode: 'READ_ONLY' })).toEqual({
      ok: true,
      durationMinutes: 30,
      accessMode: 'READ_ONLY',
    })
    expect(model.validateSupportGrantInitiation({ durationMinutes: 120, accessMode: 'READ_ONLY' })).toEqual({
      ok: true,
      durationMinutes: 120,
      accessMode: 'READ_ONLY',
    })
    expect(model.validateSupportGrantInitiation({ durationMinutes: 121, accessMode: 'READ_ONLY' })).toEqual({
      ok: false,
      errorCode: 'DURATION_EXCEEDS_MAX',
    })
    expect(model.validateSupportGrantInitiation({ durationMinutes: 0, accessMode: 'READ_ONLY' })).toEqual({
      ok: false,
      errorCode: 'INVALID_DURATION',
    })
    expect(model.validateSupportGrantInitiation({ durationMinutes: 60, accessMode: 'READ_WRITE' })).toEqual({
      ok: false,
      errorCode: 'SCOPE_MUST_BE_READ_ONLY',
    })

    expect(model.formatCountdown(24 * 60 * 60 * 1000, 'zh-CN')).toContain('24')
    expect(model.formatCountdown(90 * 60 * 1000, 'en')).toContain('01h 30m 00s')

    const snapBase = model.buildDefaultOwnershipSupportSnapshot({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_OWNER_UUID,
    })
    expect(UUID_RE.test(JSON.stringify(snapBase))).toBe(false)

    const liveGrantRes = model.normalizeSupportGrantsPayload(
      {
        grant: {
          id: RAW_GRANT_UUID,
          status: 'APPROVED',
          accessMode: 'READ_ONLY',
          durationMinutes: 60,
          approvedAt: '2026-12-16T09:00:00.000Z',
          expiresAt: '2026-12-16T10:00:00.000Z',
          ticketId: RAW_TICKET_UUID,
          staffName: `Support Specialist ${RAW_STAFF_UUID}`,
        },
      },
      Date.parse('2026-12-16T09:15:00.000Z'),
    )
    expect(liveGrantRes.ok).toBe(true)
    if (liveGrantRes.ok) {
      expect(liveGrantRes.lifecycle).toBe('LIVE')
      expect(UUID_RE.test(liveGrantRes.activeGrant?.staffLabel ?? '')).toBe(false)
      expect(UUID_RE.test(liveGrantRes.activeGrant?.ticketCode ?? '')).toBe(false)

      const liveSnap: OwnershipSupportSnapshot = {
        ...snapBase,
        supportBackendConnected: true,
        supportLifecycle: liveGrantRes.lifecycle,
        activeGrant: liveGrantRes.activeGrant,
        endedGrant: null,
      }
      const afterExpiry = model.expireSupportGrantIfNeeded(liveSnap, Date.parse('2026-12-16T10:00:01.000Z'))
      expect(afterExpiry.supportLifecycle).toBe('NO_ACCESS')
      expect(afterExpiry.activeGrant).toBeNull()
      expect(afterExpiry.endedGrant?.reason).toBe('EXPIRED')
    }
  })

  it('4. page.tsx 严格执行 requireSession、LocalDemoNotice 未开通守卫与正式态零 UUID 渲染', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
    )

    const pageMod = await loadOwnershipModule<OwnershipPageModule>('page.tsx')

    demoGuardMock.mockResolvedValueOnce(true)
    const demoPage = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(demoPage.type).toBe(AppShell)
    expect(demoPage.props.current).toBe('/settings/ownership')
    const demoShell = await AppShell(demoPage.props)
    await mountWithProviders('zh-CN', demoShell)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="ownership-support-grant"]')).toBeNull()

    demoGuardMock.mockResolvedValueOnce(false)
    const livePage = await pageMod.default()
    const liveShell = await AppShell(livePage.props)
    await mountWithProviders('zh-CN', liveShell)

    const main = host.querySelector('main#main')
    expect(main).not.toBeNull()
    expect(main?.querySelector('[data-workbench="ownership-support-grant"]')).not.toBeNull()
    expect(main?.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(main?.querySelector('a[href="/settings/tickets"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)
  })

  it('5. 非所有者无权态：服务端返回 403 或非 OWNER 角色时明确展示无权提示，隐藏转让表单且零 POST 请求', async () => {
    const postCalls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST') postCalls.push(url)
        if (method === 'GET' && url === '/api/ownership-transfers') {
          return jsonResponse({ error: 'forbidden', actorRole: 'ADMIN' }, 403)
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { OwnershipSupportWorkbench } = await loadOwnershipModule<{
      OwnershipSupportWorkbench: ComponentType<WorkbenchProps>
    }>('ownership-support-workbench.tsx')

    await mountWithProviders('zh-CN', h(OwnershipSupportWorkbench, { locale: 'zh-CN', autoFetch: true }))

    expect(host.querySelector('[data-slot="ownership-forbidden"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="ownership-transfer-form"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-transfer-stepup"]')).toBeNull()
    expect(postCalls).toHaveLength(0)
  })

  it('6. 所有权转让闭环：StepUpDialog 6 位 TOTP 未验证绝不发 POST，验证后进入 24h 冷静期（aria-live=polite）并支持一键 DELETE 撤销', async () => {
    const transferRequests: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/members') {
          return jsonResponse({
            actorRole: 'OWNER',
            members: [
              { id: RAW_OWNER_UUID, displayName: 'Current Owner', email: 'owner@exporter.test', role: 'OWNER', isSelf: true },
              {
                id: RAW_CANDIDATE_1_UUID,
                displayName: `Chen Wei ${RAW_CANDIDATE_1_UUID}`,
                email: 'chen.wei@exporter.test',
                role: 'ADMIN',
                status: 'ACTIVE',
              },
            ],
          })
        }
        if (method === 'GET' && url === '/api/ownership-transfers') {
          return jsonResponse({ actorRole: 'OWNER', transfer: null })
        }
        if (method === 'POST' && url === '/api/ownership-transfers') {
          const parsedBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
          transferRequests.push({ method, url, body: parsedBody })
          return jsonResponse(
            {
              transfer: {
                id: RAW_TRANSFER_UUID,
                status: 'COOLING_OFF',
                toUserId: RAW_CANDIDATE_1_UUID,
                recipientName: `Chen Wei ${RAW_CANDIDATE_1_UUID}`,
                recipientEmail: 'chen.wei@exporter.test',
                fromConfirmedAt: '2026-12-16T09:00:00.000Z',
                toConfirmedAt: '2026-12-16T09:00:00.000Z',
                coolingOffStartedAt: '2026-12-16T09:00:00.000Z',
                coolingOffUntil: '2026-12-17T09:00:00.000Z',
              },
            },
            201,
          )
        }
        if (method === 'DELETE' && url === '/api/ownership-transfers') {
          const parsedBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
          transferRequests.push({ method, url, body: parsedBody })
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { OwnershipSupportWorkbench } = await loadOwnershipModule<{
      OwnershipSupportWorkbench: ComponentType<WorkbenchProps>
    }>('ownership-support-workbench.tsx')

    await mountWithProviders('zh-CN', h(OwnershipSupportWorkbench, { locale: 'zh-CN', autoFetch: true }))

    // 全 DOM（含 select option value）零 36 位 UUID
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const form = host.querySelector<HTMLFormElement>('form[data-slot="ownership-transfer-form"]')
    const select = host.querySelector<HTMLSelectElement>('select[data-field="transfer-recipient"]')
    const riskCheckbox = host.querySelector<HTMLInputElement>('input[data-field="transfer-risk-ack"]')
    expect(form).not.toBeNull()
    expect(select).not.toBeNull()
    expect(riskCheckbox).not.toBeNull()
    expect(riskCheckbox?.closest('ul')).toBeNull()

    // 1) 未选择接收人且未勾选风险声明直接提交 -> 行内报错 role="alert"，绝不打开 StepUpDialog，零 POST
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-slot="ownership-error"][role="alert"]')).not.toBeNull()
    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(transferRequests).toHaveLength(0)

    // 2) 选择接收人但未勾选风险声明 -> 依然阻断，零 POST
    const candidateOption = Array.from(select?.options ?? []).find((opt) => opt.value.startsWith('MBR-'))
    expect(candidateOption).toBeDefined()
    await act(async () => {
      if (select && candidateOption) setSelectValue(select, candidateOption.value)
    })
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-slot="ownership-error"][role="alert"]')).not.toBeNull()
    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(transferRequests).toHaveLength(0)

    // 3) 勾选风险声明后提交 -> 打开 StepUpDialog（OX01 6 位 TOTP 再验证），此时尚未验证，零 POST
    await act(async () => {
      riskCheckbox?.click()
    })
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    const stepUpDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    expect(stepUpDlg).not.toBeNull()
    expect(transferRequests).toHaveLength(0)

    // 4) 输入非法 5 位验证码提交 -> 弹窗内 role="alert" 拦截，零 POST
    const totpInput = stepUpDlg?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm = stepUpDlg?.querySelector<HTMLFormElement>('form')
    expect(totpInput).not.toBeNull()
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '12345')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(stepUpDlg?.querySelector('[role="alert"]')).not.toBeNull()
    expect(transferRequests).toHaveLength(0)

    // 5) 输入合法 6 位 TOTP（654321）提交 -> 发送 POST /api/ownership-transfers 并进入 24 小时冷静期态
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '654321')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(transferRequests).toHaveLength(1)
    expect(transferRequests[0]).toEqual({
      method: 'POST',
      url: '/api/ownership-transfers',
      body: {
        toUserId: RAW_CANDIDATE_1_UUID,
        totpCode: '654321',
        riskAccepted: true,
      },
    })

    const coolingCard = host.querySelector<HTMLElement>('[data-slot="ownership-cooling-off"]')
    expect(coolingCard).not.toBeNull()
    const countdownEl = coolingCard?.querySelector<HTMLElement>('[data-slot="cooling-off-countdown"]')
    expect(countdownEl).not.toBeNull()
    expect(countdownEl?.getAttribute('aria-live')).toBe('polite')
    expect(countdownEl?.textContent ?? '').toContain('24')
    expect(coolingCard?.querySelector('[data-slot="cooling-off-privilege-guard"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 6) 冷静期内点击一键撤销转让 -> 发送 DELETE /api/ownership-transfers 并回到初始可发起态 + 回执提示
    const cancelTransferBtn = coolingCard?.querySelector<HTMLButtonElement>('button[data-action="cancel-ownership-transfer"]')
    expect(cancelTransferBtn).not.toBeNull()
    expect(cancelTransferBtn?.className).toContain('min-h-11')
    await act(async () => {
      cancelTransferBtn?.click()
    })
    await flushUi()

    expect(transferRequests).toHaveLength(2)
    expect(transferRequests[1]?.method).toBe('DELETE')
    expect(transferRequests[1]?.url).toBe('/api/ownership-transfers')
    expect(host.querySelector('[data-slot="ownership-cooling-off"]')).toBeNull()
    expect(host.querySelector('[data-slot="ownership-receipt"][role="status"]')).not.toBeNull()
  })

  it('7. 后端未接通（404/501）诚实降级：转让与客服授权均诚实告知未连接，绝不伪造冷静期或活跃客服会话', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST') {
          return jsonResponse({ error: 'not implemented' }, 501)
        }
        return new Response(null, { status: 404 })
      }),
    )

    const model = await loadOwnershipModule<OwnershipSupportModelModule>('ownership-support-model.ts')
    const { OwnershipSupportWorkbench } = await loadOwnershipModule<{
      OwnershipSupportWorkbench: ComponentType<WorkbenchProps>
    }>('ownership-support-workbench.tsx')

    const baseSnap = model.buildDefaultOwnershipSupportSnapshot({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_OWNER_UUID,
    })
    const withCandidate: OwnershipSupportSnapshot = {
      ...baseSnap,
      candidates: [
        {
          code: 'MBR-A1B2C3',
          memberId: RAW_CANDIDATE_1_UUID,
          displayName: 'Lin Mei',
          email: 'lin.mei@exporter.test',
          role: 'ADMIN',
          isSelf: false,
        },
      ],
    }

    await mountWithProviders(
      'zh-CN',
      h(OwnershipSupportWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: withCandidate,
        autoFetch: true,
      }),
    )

    expect(host.querySelector('[data-slot="ownership-backend-pending"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="support-backend-pending"]')).not.toBeNull()

    // 尝试提交转让（过 StepUpDialog 后收到 501） -> 诚实提示未连接，绝不伪造冷静期卡片
    const select = host.querySelector<HTMLSelectElement>('select[data-field="transfer-recipient"]')
    const riskCheckbox = host.querySelector<HTMLInputElement>('input[data-field="transfer-risk-ack"]')
    const transferForm = host.querySelector<HTMLFormElement>('form[data-slot="ownership-transfer-form"]')
    await act(async () => {
      if (select) setSelectValue(select, 'MBR-A1B2C3')
      riskCheckbox?.click()
    })
    await act(async () => {
      transferForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    const stepUpDlg = host.querySelector<HTMLDialogElement>('dialog[open]')
    const totpInput = stepUpDlg?.querySelector<HTMLInputElement>('input[name="totpCode"]')
    const stepUpForm = stepUpDlg?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      if (totpInput) setInputValue(totpInput, '888999')
    })
    await act(async () => {
      stepUpForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.querySelector('[data-slot="ownership-cooling-off"]')).toBeNull()
    expect(host.querySelector('[data-slot="ownership-action-pending"]')).not.toBeNull()

    // 尝试提交客服只读授权（收到 501） -> 诚实提示未连接，绝不伪造顶部 grantlive 状态条
    const supportForm = host.querySelector<HTMLFormElement>('form[data-slot="support-grant-form"]')
    await act(async () => {
      supportForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.querySelector('[data-slot="support-grant-live-banner"]')).toBeNull()
    expect(host.querySelector('[data-slot="support-action-pending"]')).not.toBeNull()
  })

  it('8. 客服临时只读授权闭环：>120 分钟强拦截、grantlive 顶部常驻条、一键 DELETE 收回与到期自动转 noaccess 及 OX11 举报指引', async () => {
    const supportCalls: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = []

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url === '/api/support-grants') {
          return jsonResponse({ grant: null })
        }
        if (method === 'POST' && url === '/api/support-grants') {
          const parsedBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
          supportCalls.push({ method, url, body: parsedBody })
          return jsonResponse(
            {
              grant: {
                id: RAW_GRANT_UUID,
                status: 'APPROVED',
                accessMode: 'READ_ONLY',
                durationMinutes: 60,
                approvedAt: '2026-12-16T09:00:00.000Z',
                expiresAt: '2026-12-16T10:00:00.000Z',
                ticketId: RAW_TICKET_UUID,
                staffName: `Platform Support ${RAW_STAFF_UUID}`,
              },
            },
            201,
          )
        }
        if (method === 'DELETE' && url === '/api/support-grants') {
          const parsedBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
          supportCalls.push({ method, url, body: parsedBody })
          return new Response(null, { status: 204 })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const model = await loadOwnershipModule<OwnershipSupportModelModule>('ownership-support-model.ts')
    const { OwnershipSupportWorkbench } = await loadOwnershipModule<{
      OwnershipSupportWorkbench: ComponentType<WorkbenchProps>
    }>('ownership-support-workbench.tsx')

    await mountWithProviders('zh-CN', h(OwnershipSupportWorkbench, { locale: 'zh-CN', autoFetch: true }))

    // 校验只读范围锁定标识、时长单选框未套 <ul>、OX11 违规举报与工单指引链接完备
    expect(host.querySelector('[data-slot="support-scope-readonly"]')).not.toBeNull()
    const presetRadio = host.querySelector<HTMLInputElement>('input[type="radio"][name="supportDurationPreset"]')
    expect(presetRadio).not.toBeNull()
    expect(presetRadio?.closest('ul')).toBeNull()

    const ox11Guide = host.querySelector<HTMLElement>('[data-slot="ox11-abuse-report-guide"]')
    expect(ox11Guide).not.toBeNull()
    expect(ox11Guide?.querySelector('a[data-action="ox11-support-tickets"][href="/settings/tickets"]')).not.toBeNull()
    expect(ox11Guide?.querySelector('a[data-action="ox11-public-abuse-report"][href="/report"]')).not.toBeNull()

    // 1) 输入超出 2 小时（150 分钟）提交 -> 强拦截 role="alert"，零 POST 请求
    const durationInput = host.querySelector<HTMLInputElement>('input[data-field="support-duration-minutes"]')
    const supportForm = host.querySelector<HTMLFormElement>('form[data-slot="support-grant-form"]')
    expect(durationInput).not.toBeNull()
    expect(supportForm).not.toBeNull()

    await act(async () => {
      if (durationInput) setInputValue(durationInput, '150')
    })
    await act(async () => {
      supportForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    expect(host.querySelector('[data-slot="support-grant-error"][role="alert"]')).not.toBeNull()
    expect(supportCalls).toHaveLength(0)

    // 2) 选择 60 分钟预设并提交 -> 发送 POST /api/support-grants（严格 READ_ONLY），顶部出现 grantlive 常驻条
    const preset60 = host.querySelector<HTMLInputElement>('input[type="radio"][name="supportDurationPreset"][value="60"]')
    expect(preset60).not.toBeNull()
    await act(async () => {
      preset60?.click()
    })
    await act(async () => {
      supportForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(supportCalls).toHaveLength(1)
    expect(supportCalls[0]?.method).toBe('POST')
    expect(supportCalls[0]?.url).toBe('/api/support-grants')
    expect(supportCalls[0]?.body).toMatchObject({
      durationMinutes: 60,
      accessMode: 'READ_ONLY',
      consentVia: 'ADMIN_CONSOLE',
    })

    const liveBanner = host.querySelector<HTMLElement>('[data-slot="support-grant-live-banner"]')
    expect(liveBanner).not.toBeNull()
    expect(liveBanner?.getAttribute('aria-live')).toBe('polite')
    expect(liveBanner?.querySelector('[data-slot="support-grant-live-countdown"]')?.textContent ?? '').toContain('01')
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 3) 点击一键立即收回 -> 发送 DELETE /api/support-grants，顶部常驻条立即消失并切换为 noaccess 回执态
    const revokeBtn = liveBanner?.querySelector<HTMLButtonElement>('button[data-action="revoke-support-grant"]')
    expect(revokeBtn).not.toBeNull()
    expect(revokeBtn?.className).toContain('min-h-11')
    await act(async () => {
      revokeBtn?.click()
    })
    await flushUi()

    expect(supportCalls).toHaveLength(2)
    expect(supportCalls[1]?.method).toBe('DELETE')
    expect(supportCalls[1]?.url).toBe('/api/support-grants')
    expect(host.querySelector('[data-slot="support-grant-live-banner"]')).toBeNull()
    expect(host.querySelector('[data-slot="support-grant-noaccess"][role="status"]')).not.toBeNull()

    // 4) 验证到期自动切换 noaccess：服务端下发已过期或即将到期的授权时自动归入 noaccess
    const expiringSnap: OwnershipSupportSnapshot = {
      ...model.buildDefaultOwnershipSupportSnapshot({ rawTenantId: RAW_TENANT_UUID, rawUserId: RAW_OWNER_UUID }),
      supportBackendConnected: true,
      supportLifecycle: 'LIVE',
      activeGrant: {
        code: 'SUP-EXP001',
        grantId: RAW_GRANT_UUID,
        accessMode: 'READ_ONLY',
        durationMinutes: 30,
        approvedAt: '2026-12-16T08:30:05.000Z',
        expiresAt: '2026-12-16T09:00:05.000Z',
        ticketCode: 'TKT-100200',
        staffLabel: 'Support Desk',
      },
      endedGrant: null,
    }

    vi.useFakeTimers()
    vi.setSystemTime(new Date(BASE_NOW_ISO))
    await mountWithProviders(
      'zh-CN',
      h(OwnershipSupportWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: expiringSnap,
        autoFetch: false,
      }),
    )
    expect(host.querySelector('[data-slot="support-grant-live-banner"]')).not.toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })
    expect(host.querySelector('[data-slot="support-grant-live-banner"]')).toBeNull()
    expect(host.querySelector('[data-slot="support-grant-noaccess"][role="status"]')).not.toBeNull()
  })

  it('9. 英文（en）全态零中文残留、503 故障隔离一键重试恢复与全交互控件 min-h-11（>=44px）核验', async () => {
    let ownershipCalls = 0
    let supportCalls = 0

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        if (url === '/api/ownership-transfers') {
          ownershipCalls += 1
          if (ownershipCalls === 1) return jsonResponse({ error: 'unavailable' }, 503)
          return jsonResponse({
            actorRole: 'OWNER',
            transfer: null,
          })
        }
        if (url === '/api/members') {
          return jsonResponse({
            actorRole: 'OWNER',
            members: [
              {
                id: RAW_CANDIDATE_1_UUID,
                displayName: 'Alex Morgan',
                email: 'alex.morgan@exporter.test',
                role: 'ADMIN',
                status: 'ACTIVE',
              },
            ],
          })
        }
        if (url === '/api/support-grants') {
          supportCalls += 1
          if (supportCalls === 1) return jsonResponse({ error: 'unavailable' }, 503)
          return jsonResponse({
            grant: {
              id: RAW_GRANT_UUID,
              status: 'APPROVED',
              accessMode: 'READ_ONLY',
              durationMinutes: 30,
              approvedAt: '2026-12-16T08:50:00.000Z',
              expiresAt: '2026-12-16T09:20:00.000Z',
              staffName: 'Support Team',
            },
          })
        }
        return new Response(null, { status: 404 })
      }),
    )

    const { OwnershipSupportWorkbench } = await loadOwnershipModule<{
      OwnershipSupportWorkbench: ComponentType<WorkbenchProps>
    }>('ownership-support-workbench.tsx')

    await mountWithProviders('en', h(OwnershipSupportWorkbench, { locale: 'en', autoFetch: true }))

    expect(host.querySelector('[data-slot="ownership-load-error"][role="alert"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="support-load-error"][role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryOwnershipBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-ownership"]')
    const retrySupportBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-support"]')
    expect(retryOwnershipBtn?.className).toContain('min-h-11')
    expect(retrySupportBtn?.className).toContain('min-h-11')

    await act(async () => {
      retryOwnershipBtn?.click()
      retrySupportBtn?.click()
    })
    await flushUi()

    expect(ownershipCalls).toBe(2)
    expect(supportCalls).toBe(2)
    expect(host.querySelector('[data-slot="ownership-load-error"]')).toBeNull()
    expect(host.querySelector('[data-slot="support-load-error"]')).toBeNull()
    expect(host.querySelector('[data-slot="support-grant-live-banner"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    const workbench = host.querySelector<HTMLElement>('[data-workbench="ownership-support-grant"]')
    expect(workbench).not.toBeNull()
    for (const btn of Array.from(workbench?.querySelectorAll<HTMLButtonElement>('button') ?? [])) {
      expect(btn.className, `按钮缺少 min-h-11：${btn.textContent}`).toContain('min-h-11')
    }
    for (const sel of Array.from(workbench?.querySelectorAll<HTMLSelectElement>('select') ?? [])) {
      expect(sel.className, `下拉框缺少 min-h-11：${sel.name}`).toContain('min-h-11')
    }
    for (const link of Array.from(workbench?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])) {
      expect(link.className, `链接按钮缺少 min-h-11：${link.textContent}`).toContain('min-h-11')
    }
    for (const chk of Array.from(workbench?.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]') ?? [])) {
      const wrappingLabel = chk.closest('label')
      expect(wrappingLabel?.className ?? '', `单复选框触控标签缺少 min-h-11：${chk.name}`).toContain('min-h-11')
    }
  })
})
