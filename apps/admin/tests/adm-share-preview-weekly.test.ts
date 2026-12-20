// @vitest-environment happy-dom
// ADM-SHARE-PREVIEW-WEEKLY（J2-03 TDD 先红后锁一次性验收测试）：
// 1. 独占路径 apps/admin/src/app/site/share-preview/** 静态门禁：Tokens v2 零硬编码色值、零 100vw/100vh、纯模型零 'use client'、原生 <dialog> 零冗余 role/aria-modal；
// 2. 双语卫生门禁：messages.zh-CN.json 与 messages.en.json 键集 100% 递归对称、英文零中文残留、零内部规格/画框代号与调试口吻泄露；
// 3. 纯同构领域模型：36 位 UUID 全量脱敏、24h/7d/14d 小时映射与按时间过期判定、严格邮箱校验/大小写去重/10 人上限、测试周报回执状态归一化；
// 4. 路由边界：page.tsx requireSession + AppShell + LocalDemoNotice 守卫、loading.tsx aria-busy 骨架屏、'use client' error.tsx 安全错误恢复；
// 5. 限时预览分享链接生成：草稿/已发布切换、24 小时/7 天/14 天有效期选择、禁止搜索引擎收录与水印无后台权限声明、POST /api/merchant/sites/[siteId]/preview-links；
// 6. 预览链接清单按时间判定有效/已过期与一键复制无障碍回执（aria-live="polite"）；
// 7. 原生 <dialog> 确认吊销预览链接：取消零请求、确认调用 DELETE /api/merchant/sites/[siteId]/preview-links/[linkId] 并立即移除；
// 8. 经营周报配置与收件人管理：启停开关、zh-CN/en 报表语言、严格邮箱格式校验、去重与 10 人上限拦截、PUT 保存配置；
// 9. 立即发送测试周报诚实回执（POST /api/merchant/analytics/weekly-report/send-test）：未接通或 404/501/503 诚实展示预览摘要降级说明（严禁伪造已送达收件箱）；
// 10. 403 只读角色禁用生成/吊销/发送、500 故障保留草稿可重试、飞行中防连点互斥锁；
// 11. 全交互控件 min-h-11（>=44px）、1440/390 双视口零横向溢出、英文渲染零中文残留与 DOM 全量零 36 位 UUID 泄露。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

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
const ROUTE_DIR = resolve(HERE, '../src/app/site/share-preview')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555511'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22'
const SITE_UUID = '22222222-3333-4444-8555-666666666633'
const LINK_UUID_ACTIVE = '33333333-4444-4555-8666-777777777701'
const LINK_UUID_EXPIRED = '33333333-4444-4555-8666-777777777702'
const LINK_UUID_NEW = '33333333-4444-4555-8666-777777777703'

const FIXED_NOW_MS = Date.parse('2026-12-17T12:00:00.000Z')

type PreviewExpiryPreset = '24h' | '7d' | '14d'
type PreviewTargetScope = 'draft' | 'published'
type WeeklyReportLocale = 'zh-CN' | 'en'
type SharePreviewActorRole = 'owner' | 'admin' | 'editor' | 'viewer'

interface SharePreviewWorkspaceSummary {
  readonly workspaceShortRef: string
  readonly operatorShortRef: string
  readonly defaultSiteKey: string
  readonly siteDisplayRef: string
  readonly actorRole: SharePreviewActorRole
  readonly readOnly: boolean
  readonly scopeKey: string
}

interface PreviewLinkRecord {
  readonly linkId: string
  readonly displayRef: string
  readonly rawShareUrl: string
  readonly displayUrl: string
  readonly targetScope: PreviewTargetScope
  readonly expiryPreset: PreviewExpiryPreset
  readonly createdAtIso: string | null
  readonly expiresAtIso: string | null
  readonly expired: boolean
  readonly remainingHours: number
  readonly note: string | null
  readonly noindex: true
  readonly watermarked: true
  readonly adminAccess: false
}

interface WeeklyReportConfigState {
  readonly enabled: boolean
  readonly reportLocale: WeeklyReportLocale
  readonly recipients: readonly string[]
}

interface WeeklyReportPreviewMetrics {
  readonly periodLabel: string | null
  readonly inquiriesCount: number | null
  readonly visitorsCount: number | null
  readonly quoteConversionsCount: number | null
}

type RecipientAdditionResult =
  | {
      readonly ok: true
      readonly recipients: readonly string[]
      readonly added: readonly string[]
    }
  | {
      readonly ok: false
      readonly reason: 'EMPTY' | 'INVALID_FORMAT' | 'DUPLICATE' | 'LIMIT_EXCEEDED'
      readonly detail?: string
    }

type WeeklyTestSendOutcome =
  | {
      readonly kind: 'sent'
      readonly recipientCount: number
      readonly sentAtIso: string | null
      readonly summary: WeeklyReportPreviewMetrics | null
    }
  | {
      readonly kind: 'unconnected_preview'
      readonly summary: WeeklyReportPreviewMetrics | null
    }
  | {
      readonly kind: 'forbidden'
    }
  | {
      readonly kind: 'retryable_error'
    }

interface SharePreviewModelModule {
  readonly PREVIEW_EXPIRY_PRESETS: readonly PreviewExpiryPreset[]
  readonly PREVIEW_TARGET_SCOPES: readonly PreviewTargetScope[]
  readonly WEEKLY_REPORT_LOCALES: readonly WeeklyReportLocale[]
  readonly MAX_WEEKLY_RECIPIENTS: number
  readonly SHARE_PREVIEW_API_ENDPOINTS: {
    readonly previewLinks: (siteId: string) => string
    readonly revokePreviewLink: (siteId: string, linkId: string) => string
    readonly weeklyReportConfig: string
    readonly weeklyReportSendTest: string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortRef: (rawId: string, prefix?: 'ORG' | 'USR' | 'SIT' | 'LNK' | 'REF') => string
  readonly redactRawUuids: (value: string, prefix?: 'ORG' | 'USR' | 'SIT' | 'LNK' | 'REF') => string
  readonly isReadOnlyRole: (role: unknown) => boolean
  readonly buildSharePreviewWorkspaceSummary: (input: {
    readonly rawTenantId: string
    readonly rawUserId: string
    readonly rawSiteId?: string
    readonly actorRole?: string
    readonly locale?: EnabledAdminLocale
  }) => SharePreviewWorkspaceSummary
  readonly presetToDurationHours: (preset: PreviewExpiryPreset) => 24 | 168 | 336
  readonly computePreviewExpiryState: (expiresAtIso: string | null, nowMs?: number) => { readonly expired: boolean; readonly remainingHours: number }
  readonly normalizePreviewLinkRecord: (raw: unknown, nowMs?: number, indexHint?: number) => PreviewLinkRecord | null
  readonly isValidEmailAddress: (email: string) => boolean
  readonly validateAndAddRecipients: (existing: readonly string[], rawCandidateInput: string, maxRecipients?: number) => RecipientAdditionResult
  readonly resolveWeeklyTestSendOutcome: (httpStatus: number, payload: unknown) => WeeklyTestSendOutcome
}

interface SharePreviewWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary: SharePreviewWorkspaceSummary
  readonly siteId?: string
  readonly initialLinks?: readonly PreviewLinkRecord[]
  readonly initialWeeklyConfig?: WeeklyReportConfigState
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowMs?: number
  readonly copyText?: (text: string) => Promise<void>
}

interface SharePreviewWorkbenchModule {
  readonly SharePreviewWorkbench: ComponentType<SharePreviewWorkbenchProps>
}

interface SharePreviewPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(relFile: string): Promise<T> {
  const abs = resolve(ROUTE_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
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

function collectFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, value)
  } else {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const EDITOR_WORKSPACE: SharePreviewWorkspaceSummary = {
  workspaceShortRef: 'ORG-11115511',
  operatorShortRef: 'USR-AAAAEE22',
  defaultSiteKey: 'current',
  siteDisplayRef: 'SIT-22226633',
  actorRole: 'editor',
  readOnly: false,
  scopeKey: 'ORG-11115511:USR-AAAAEE22:editor:zh-CN',
}

const VIEWER_WORKSPACE: SharePreviewWorkspaceSummary = {
  workspaceShortRef: 'ORG-11115511',
  operatorShortRef: 'USR-AAAAEE22',
  defaultSiteKey: 'current',
  siteDisplayRef: 'SIT-22226633',
  actorRole: 'viewer',
  readOnly: true,
  scopeKey: 'ORG-11115511:USR-AAAAEE22:viewer:zh-CN',
}

const FORBIDDEN_SPEC_CODE_RE =
  /\b(?:UI-OV-\d+|UI-DK-\d+|UI-DX-\d+|OS01|OS02|OS03|B-\d{3}|A3-\d{2}|B2-\d{2}|C9-\d{2}|L09|L12)\b|·\s*R3\b|[（(]R3[）)]|R3\s*接入|[（(]O\d+(?:\.\d+)?[）)]|[（(]I1[）)]|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/i

describe('ADM-SHARE-PREVIEW-WEEKLY · 网站限时预览分享链接生成吊销与经营周报收件人发送专页', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: TENANT_UUID,
      userId: USER_UUID,
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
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
  })

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    await act(async () =>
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
      ),
    )
  }

  it('1. 独占路径与静态源码门禁：Tokens v2 零硬编码色值、零 100vw/100vh、纯领域模型零 use client、原生 dialog 零冗余 ARIA', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'share-preview-model.ts',
      'revoke-preview-dialog.tsx',
      'share-preview-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const rel of requiredFiles) {
      const abs = resolve(ROUTE_DIR, rel)
      expect(existsSync(abs), `缺少必要专页文件 ${rel}`).toBe(true)
    }

    const errorSrc = readFileSync(resolve(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = readFileSync(resolve(ROUTE_DIR, 'share-preview-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const dialogSrc = stripComments(readFileSync(resolve(ROUTE_DIR, 'revoke-preview-dialog.tsx'), 'utf8'))
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal\s*=/)

    const codeFiles = collectFiles(ROUTE_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(6)

    for (const file of codeFiles) {
      const stripped = stripComments(readFileSync(file, 'utf8'))
      expect(stripped, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(stripped, `${file} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(stripped, `${file} 禁止使用 100vw/100vh`).not.toMatch(/\b100v[wh]\b/)
      expect(stripped, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(stripped, `${file} 禁止残留内部编号或调试口吻`).not.toMatch(FORBIDDEN_SPEC_CODE_RE)
    }
  })

  it('2. 双语对称与文案卫生门禁：messages.zh-CN.json 与 messages.en.json 100% 递归对称、英文零中文残留、零内部代号泄露', () => {
    const zhRaw = JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(resolve(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown

    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThanOrEqual(35)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en:${key} 不得泄露内部编号`).not.toMatch(FORBIDDEN_SPEC_CODE_RE)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN:${key} 不能为空`).not.toBe('')
      expect(val, `zh-CN:${key} 不得泄露内部编号`).not.toMatch(FORBIDDEN_SPEC_CODE_RE)
    }

    const allZhText = Object.values(zhFlat).join('\n')
    expect(allZhText).toContain('预览链接附带禁止搜索引擎收录标记与水印，不含后台管理权限')
    expect(allZhText).toContain('已生成周报预览摘要，外部发信通道尚未接入，暂未实际外发邮件')
  })

  it('3. 纯同构领域模型契约：36 位 UUID 全量脱敏、有效期小时映射与过期判定、严格邮箱校验/去重/10 人上限及回执状态归一化', async () => {
    const model = await importRouteModule<SharePreviewModelModule>('share-preview-model.ts')

    expect(model.PREVIEW_EXPIRY_PRESETS).toEqual(['24h', '7d', '14d'])
    expect(model.PREVIEW_TARGET_SCOPES).toEqual(['draft', 'published'])
    expect(model.WEEKLY_REPORT_LOCALES).toEqual(['zh-CN', 'en'])
    expect(model.MAX_WEEKLY_RECIPIENTS).toBe(10)

    expect(model.SHARE_PREVIEW_API_ENDPOINTS.previewLinks(SITE_UUID)).toBe(`/api/merchant/sites/${SITE_UUID}/preview-links`)
    expect(model.SHARE_PREVIEW_API_ENDPOINTS.revokePreviewLink(SITE_UUID, LINK_UUID_ACTIVE)).toBe(
      `/api/merchant/sites/${SITE_UUID}/preview-links/${LINK_UUID_ACTIVE}`,
    )
    expect(model.SHARE_PREVIEW_API_ENDPOINTS.weeklyReportSendTest).toBe('/api/merchant/analytics/weekly-report/send-test')

    // UUID 脱敏
    expect(model.containsRawUuid(`id=${TENANT_UUID}`)).toBe(true)
    const scrubbed = model.redactRawUuids(`site:${SITE_UUID} link:${LINK_UUID_ACTIVE}`, 'REF')
    expect(model.containsRawUuid(scrubbed)).toBe(false)
    const summary = model.buildSharePreviewWorkspaceSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      rawSiteId: SITE_UUID,
      actorRole: 'owner',
      locale: 'zh-CN',
    })
    expect(JSON.stringify(summary)).not.toMatch(RAW_UUID_RE)
    expect(summary.readOnly).toBe(false)
    expect(model.isReadOnlyRole('viewer')).toBe(true)
    expect(model.isReadOnlyRole('editor')).toBe(false)

    // 有效期与按时间过期判定
    expect(model.presetToDurationHours('24h')).toBe(24)
    expect(model.presetToDurationHours('7d')).toBe(168)
    expect(model.presetToDurationHours('14d')).toBe(336)
    expect(model.computePreviewExpiryState('2026-12-18T12:00:00.000Z', FIXED_NOW_MS)).toEqual({
      expired: false,
      remainingHours: 24,
    })
    expect(model.computePreviewExpiryState('2026-12-17T12:00:00.000Z', FIXED_NOW_MS)).toEqual({
      expired: true,
      remainingHours: 0,
    })
    expect(model.computePreviewExpiryState('2026-12-16T23:59:59.000Z', FIXED_NOW_MS)).toEqual({
      expired: true,
      remainingHours: 0,
    })

    // 邮箱严格校验、大小写去重与 10 人上限拦截
    expect(model.isValidEmailAddress('ceo@trade-global.com')).toBe(true)
    expect(model.isValidEmailAddress('invalid-email')).toBe(false)
    expect(model.isValidEmailAddress('missing-tld@domain')).toBe(false)
    expect(model.isValidEmailAddress('double..dot@domain.com')).toBe(false)

    expect(model.validateAndAddRecipients([], '   ')).toEqual({ ok: false, reason: 'EMPTY' })
    expect(model.validateAndAddRecipients([], 'bad@@domain.com')).toMatchObject({ ok: false, reason: 'INVALID_FORMAT' })

    const batchAdded = model.validateAndAddRecipients([], 'Sales@Brand.com, sales@brand.com; ops@brand.com')
    expect(batchAdded).toEqual({
      ok: true,
      recipients: ['sales@brand.com', 'ops@brand.com'],
      added: ['sales@brand.com', 'ops@brand.com'],
    })

    const dupSingle = model.validateAndAddRecipients(['sales@brand.com'], 'SALES@brand.com')
    expect(dupSingle).toMatchObject({ ok: false, reason: 'DUPLICATE' })

    const tenEmails = Array.from({ length: 10 }, (_, idx) => `member${idx + 1}@brand.com`)
    expect(model.validateAndAddRecipients(tenEmails, 'member11@brand.com')).toMatchObject({
      ok: false,
      reason: 'LIMIT_EXCEEDED',
    })

    // 测试发送回执归一化：404 / 501 / 503 及未接通标记一律映射为 unconnected_preview
    expect(model.resolveWeeklyTestSendOutcome(404, { error: 'Not Found' }).kind).toBe('unconnected_preview')
    expect(model.resolveWeeklyTestSendOutcome(501, { code: 'NOT_IMPLEMENTED' }).kind).toBe('unconnected_preview')
    expect(model.resolveWeeklyTestSendOutcome(503, { code: 'MAILER_UNAVAILABLE' }).kind).toBe('unconnected_preview')
    expect(model.resolveWeeklyTestSendOutcome(200, { mailChannelConnected: false, inquiriesCount: 18 }).kind).toBe('unconnected_preview')
    expect(model.resolveWeeklyTestSendOutcome(200, { delivered: true, deliveredCount: 3 }).kind).toBe('sent')
    expect(model.resolveWeeklyTestSendOutcome(403, { error: 'Forbidden' }).kind).toBe('forbidden')
    expect(model.resolveWeeklyTestSendOutcome(500, { error: 'Internal Server Error' }).kind).toBe('retryable_error')
  })

  it('4. RSC 路由级会话守卫、本地未开通演示租户隔离与加载/出错边界（page.tsx / loading.tsx / error.tsx）', async () => {
    const pageMod = await importRouteModule<SharePreviewPageModule>('page.tsx')
    const loadingMod = await importRouteModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 正常登录会话渲染 AppShell 且不向客户端透传原始 36 位 UUID
    const element = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(element.props.current).toBe('/site/share-preview')
    expect(JSON.stringify(element.props)).not.toMatch(RAW_UUID_RE)

    // 本地未开通演示租户渲染中性 LocalDemoNotice（无 role="alert"，含 /onboarding 入口）
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoElement = await pageMod.default()
    await mountWithIntl('zh-CN', demoElement.props.children)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()

    // loading.tsx 骨架边界
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx 安全错误恢复边界
    const resetSpy = vi.fn()
    const secretError = Object.assign(new Error('FATAL postgres://admin:secret@10.0.0.5/prod'), {
      digest: 'DIGEST_SPW_01',
      stack: 'Error: internal-stack\n  at /srv/secret.ts:12:4',
    })
    await mountWithIntl('zh-CN', h(errorMod.default, { error: secretError, reset: resetSpy }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('internal-stack')
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)
  })

  it('5. 限时预览分享链接生成：支持草稿/已发布切换与 24h/7d/14d 有效期选择（POST /api/merchant/sites/[siteId]/preview-links）并标注水印与无管理权限', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(201, {
        link: {
          id: LINK_UUID_NEW,
          siteId: SITE_UUID,
          createdByUserId: USER_UUID,
          url: `https://preview.waimao.example/s/prv_7d_9988aabb/${LINK_UUID_NEW}`,
          targetScope: 'published',
          expiresIn: '7d',
          createdAt: '2026-12-17T12:00:00.000Z',
          expiresAt: '2026-12-24T12:00:00.000Z',
          note: '欧美大客户审稿预览',
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: EDITOR_WORKSPACE,
        siteId: SITE_UUID,
        initialLinks: [],
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    // 清晰标注“预览链接附带禁止搜索引擎收录标记与水印，不含后台管理权限”
    const securityNotice = host.querySelector('[data-preview-security-notice="true"]')
    expect(securityNotice).not.toBeNull()
    expect(securityNotice?.textContent).toContain('预览链接附带禁止搜索引擎收录标记与水印，不含后台管理权限')

    // 三档有效期按钮齐全（24h / 7d / 14d）
    for (const preset of ['24h', '7d', '14d'] as const) {
      expect(host.querySelector(`button[data-expiry-preset="${preset}"]`)).not.toBeNull()
    }

    // 切换为“已发布站点” + “7 天”有效期 + 填写备注后点击生成
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-target-scope="published"]')?.click())
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-expiry-preset="7d"]')?.click())
    const noteInput = host.querySelector<HTMLInputElement>('input[data-field="preview-note"]')
    await act(async () => {
      if (noteInput) setNativeControlValue(noteInput, '欧美大客户审稿预览')
    })

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="generate-preview-link"]')?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [postUrl, postInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(postUrl).toBe(`/api/merchant/sites/${SITE_UUID}/preview-links`)
    expect(postInit.method).toBe('POST')
    expect(JSON.parse(String(postInit.body))).toMatchObject({
      targetScope: 'published',
      expiresIn: '7d',
      durationHours: 168,
      note: '欧美大客户审稿预览',
    })

    const createdItem = host.querySelector('[data-preview-link-item]')
    expect(createdItem).not.toBeNull()
    expect(createdItem?.getAttribute('data-link-expired')).toBe('false')
    expect(createdItem?.textContent).toContain('欧美大客户审稿预览')
    // 即使后端载荷与链接中包含 36 位 UUID，DOM innerHTML 与 textContent 亦全量脱敏
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
  })

  it('6. 预览链接清单按时间判定有效/已过期状态，且一键复制触发 aria-live="polite" 成功回执', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')
    const model = await importRouteModule<SharePreviewModelModule>('share-preview-model.ts')

    const activeRecord = model.normalizePreviewLinkRecord(
      {
        id: LINK_UUID_ACTIVE,
        url: 'https://preview.waimao.example/p/tok_active_24h',
        targetScope: 'draft',
        expiresIn: '24h',
        createdAt: '2026-12-17T08:00:00.000Z',
        expiresAt: '2026-12-18T08:00:00.000Z',
        note: '春季新品页草稿',
      },
      FIXED_NOW_MS,
    )
    const expiredRecord = model.normalizePreviewLinkRecord(
      {
        id: LINK_UUID_EXPIRED,
        url: 'https://preview.waimao.example/p/tok_expired_24h',
        targetScope: 'published',
        expiresIn: '24h',
        createdAt: '2026-12-15T08:00:00.000Z',
        expiresAt: '2026-12-16T08:00:00.000Z',
        note: '上周旧版归档',
      },
      FIXED_NOW_MS,
    )
    expect(activeRecord).not.toBeNull()
    expect(expiredRecord).not.toBeNull()

    const copySpy = vi.fn().mockResolvedValue(undefined)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: EDITOR_WORKSPACE,
        siteId: SITE_UUID,
        initialLinks: [activeRecord as PreviewLinkRecord, expiredRecord as PreviewLinkRecord],
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
        copyText: copySpy,
      }),
    )

    const items = host.querySelectorAll<HTMLElement>('[data-preview-link-item]')
    expect(items.length).toBe(2)
    expect(items[0]?.getAttribute('data-link-expired')).toBe('false')
    expect(items[1]?.getAttribute('data-link-expired')).toBe('true')

    const liveRegion = host.querySelector<HTMLElement>('[data-copy-live-region="true"]')
    expect(liveRegion).not.toBeNull()
    expect(liveRegion?.getAttribute('aria-live')).toBe('polite')

    const copyBtn = items[0]?.querySelector<HTMLButtonElement>('button[data-action="copy-preview-link"]')
    expect(copyBtn).not.toBeNull()
    await act(async () => copyBtn?.click())

    expect(copySpy).toHaveBeenCalledTimes(1)
    expect(copySpy).toHaveBeenCalledWith('https://preview.waimao.example/p/tok_active_24h')
    expect((liveRegion?.textContent ?? '').trim().length).toBeGreaterThan(0)
  })

  it('7. 原生 <dialog> 确认吊销预览链接：取消零请求，确认调用 DELETE /api/merchant/sites/[siteId]/preview-links/[linkId] 并立即从清单移除', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')
    const model = await importRouteModule<SharePreviewModelModule>('share-preview-model.ts')

    const activeRecord = model.normalizePreviewLinkRecord(
      {
        id: LINK_UUID_ACTIVE,
        url: 'https://preview.waimao.example/p/tok_revoke_target',
        targetScope: 'draft',
        expiresIn: '14d',
        createdAt: '2026-12-17T10:00:00.000Z',
        expiresAt: '2026-12-31T10:00:00.000Z',
        note: '待吊销代理商预览',
      },
      FIXED_NOW_MS,
    ) as PreviewLinkRecord

    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, { revoked: true }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: EDITOR_WORKSPACE,
        siteId: SITE_UUID,
        initialLinks: [activeRecord],
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    const revokeTrigger = host.querySelector<HTMLButtonElement>('button[data-action="open-revoke-dialog"]')
    expect(revokeTrigger).not.toBeNull()
    await act(async () => revokeTrigger?.click())

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="revoke-preview-link"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)

    // 先点取消：关闭弹窗且 0 次 DELETE 请求，链接仍在列表
    const cancelBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="cancel-revoke"]')
    await act(async () => cancelBtn?.click())
    expect(dialog?.open).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelectorAll('[data-preview-link-item]').length).toBe(1)

    // 再次打开弹窗并确认吊销：触发唯一一次 DELETE 请求并立即从清单移除
    await act(async () => revokeTrigger?.click())
    expect(dialog?.open).toBe(true)
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="confirm-revoke"]')
    await act(async () => confirmBtn?.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [delUrl, delInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(delUrl).toBe(`/api/merchant/sites/${SITE_UUID}/preview-links/${LINK_UUID_ACTIVE}`)
    expect(delInit.method).toBe('DELETE')
    expect(dialog?.open).toBe(false)
    expect(host.querySelectorAll('[data-preview-link-item]').length).toBe(0)
  })

  it('8. 经营周报配置与收件人管理：启停开关、zh-CN/en 报表语言切换、严格邮箱校验、大小写去重与 10 人上限拦截', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')

    const nineRecipients = Array.from({ length: 9 }, (_, i) => `team${i + 1}@exporter.com`)
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, { saved: true }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: EDITOR_WORKSPACE,
        siteId: SITE_UUID,
        initialWeeklyConfig: {
          enabled: true,
          reportLocale: 'zh-CN',
          recipients: nineRecipients,
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    const weeklyPanel = host.querySelector<HTMLElement>('[data-panel="weekly-report"]')
    expect(weeklyPanel).not.toBeNull()

    // 启停开关与报表语言切换
    const enableSwitch = host.querySelector<HTMLButtonElement>('button[role="switch"][data-field="weekly-enabled"]')
    expect(enableSwitch?.getAttribute('aria-checked')).toBe('true')
    await act(async () => enableSwitch?.click())
    expect(enableSwitch?.getAttribute('aria-checked')).toBe('false')
    await act(async () => enableSwitch?.click())
    expect(enableSwitch?.getAttribute('aria-checked')).toBe('true')

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-report-locale="en"]')?.click())
    expect(host.querySelector<HTMLButtonElement>('button[data-report-locale="en"]')?.getAttribute('aria-pressed')).toBe('true')

    const emailInput = host.querySelector<HTMLInputElement>('input[data-field="recipient-email"]')
    const addBtn = host.querySelector<HTMLButtonElement>('button[data-action="add-recipient"]')
    expect(emailInput).not.toBeNull()
    expect(addBtn).not.toBeNull()

    // 1) 非法格式邮箱拦截
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'broken-email@')
    })
    await act(async () => addBtn?.click())
    expect(emailInput?.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[data-recipient-error="true"]')?.getAttribute('role')).toBe('alert')
    expect(host.querySelectorAll('[data-recipient-chip]').length).toBe(9)

    // 2) 大小写重复邮箱拦截（TEAM1@exporter.com 已存在）
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'TEAM1@exporter.com')
    })
    await act(async () => addBtn?.click())
    expect(host.querySelector('[data-recipient-error="true"]')?.getAttribute('role')).toBe('alert')
    expect(host.querySelectorAll('[data-recipient-chip]').length).toBe(9)

    // 3) 添加第 10 位合法收件人成功（10 / 10）
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'Director10@Exporter.com')
    })
    await act(async () => addBtn?.click())
    expect(host.querySelectorAll('[data-recipient-chip]').length).toBe(10)
    expect(host.querySelector('[data-recipient-chip][data-email="director10@exporter.com"]')).not.toBeNull()

    // 4) 尝试添加第 11 位收件人被上限 10 人严格拦截
    await act(async () => {
      if (emailInput) setNativeControlValue(emailInput, 'overflow11@exporter.com')
    })
    await act(async () => addBtn?.click())
    expect(host.querySelector('[data-recipient-error="true"]')?.getAttribute('role')).toBe('alert')
    expect(host.querySelectorAll('[data-recipient-chip]').length).toBe(10)

    // 5) 保存周报配置
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="save-weekly-config"]')?.click())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [saveUrl, saveInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(saveUrl).toBe('/api/merchant/analytics/weekly-report')
    expect(saveInit.method).toBe('PUT')
    expect(JSON.parse(String(saveInit.body))).toMatchObject({
      enabled: true,
      locale: 'en',
      recipients: [...nineRecipients, 'director10@exporter.com'],
    })
  })

  it('9. 立即发送测试周报诚实回执：发信未接通或返回 404/501/503 诚实展示未实际外发提示（严禁伪造已送达），已接通展示真实发送回执', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')

    const degradedResponses = [
      jsonResponse(404, { error: 'Route not mounted' }),
      jsonResponse(501, { code: 'MAIL_CHANNEL_NOT_IMPLEMENTED' }),
      jsonResponse(503, { code: 'SMTP_CHANNEL_UNCONNECTED' }),
      jsonResponse(200, {
        mailChannelConnected: false,
        deliveryStatus: 'unconnected',
        summary: { periodLabel: '2026-12-10 ~ 2026-12-16', inquiriesCount: 14, visitorsCount: 620, quoteConversionsCount: 5 },
      }),
    ]

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(degradedResponses[0])
      .mockResolvedValueOnce(degradedResponses[1])
      .mockResolvedValueOnce(degradedResponses[2])
      .mockResolvedValueOnce(degradedResponses[3])
      .mockResolvedValueOnce(
        jsonResponse(200, {
          mailChannelConnected: true,
          delivered: true,
          deliveryStatus: 'sent',
          deliveredCount: 2,
          sentAt: '2026-12-17T12:20:00.000Z',
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: EDITOR_WORKSPACE,
        siteId: SITE_UUID,
        initialWeeklyConfig: {
          enabled: true,
          reportLocale: 'zh-CN',
          recipients: ['owner@exporter.com', 'sales@exporter.com'],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    const sendTestBtn = host.querySelector<HTMLButtonElement>('button[data-action="send-test-weekly"]')
    expect(sendTestBtn).not.toBeNull()

    // 依次验证 404 / 501 / 503 / mailChannelConnected=false 四种未接通场景
    for (let idx = 0; idx < 4; idx++) {
      await act(async () => sendTestBtn?.click())
      const honestBanner = host.querySelector<HTMLElement>('[data-test-send-outcome="unconnected_preview"]')
      expect(honestBanner, `第 ${idx + 1} 种未接通场景缺少诚实降级横幅`).not.toBeNull()
      expect(honestBanner?.textContent).toContain('已生成周报预览摘要，外部发信通道尚未接入，暂未实际外发邮件')
      expect(host.textContent).not.toContain('已送达收件箱')
      expect(host.textContent).not.toMatch(/delivered to inbox/i)
    }

    expect(fetchMock).toHaveBeenCalledTimes(4)
    const [testUrl, testInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(testUrl).toBe('/api/merchant/analytics/weekly-report/send-test')
    expect(testInit.method).toBe('POST')

    // 第 5 次：发信通道真正接通并成功发信 -> 渲染真实发送回执
    await act(async () => sendTestBtn?.click())
    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect(host.querySelector('[data-test-send-outcome="sent"]')).not.toBeNull()
    expect(host.querySelector('[data-test-send-outcome="unconnected_preview"]')).toBeNull()
  })

  it('10. 权限与韧性门禁：403 只读角色禁用生成/吊销/发送、500 故障保留草稿可重试、异步飞行中防连点互斥锁', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')
    const model = await importRouteModule<SharePreviewModelModule>('share-preview-model.ts')

    const existingLink = model.normalizePreviewLinkRecord(
      {
        id: LINK_UUID_ACTIVE,
        url: 'https://preview.waimao.example/p/tok_readonly_check',
        targetScope: 'draft',
        expiresIn: '24h',
        createdAt: '2026-12-17T09:00:00.000Z',
        expiresAt: '2026-12-18T09:00:00.000Z',
      },
      FIXED_NOW_MS,
    ) as PreviewLinkRecord

    // 1) 403 只读角色：全部写操作按钮禁用且点击 0 请求
    const roFetch = vi.fn()
    vi.stubGlobal('fetch', roFetch)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: VIEWER_WORKSPACE,
        siteId: SITE_UUID,
        initialLinks: [existingLink],
        initialWeeklyConfig: {
          enabled: true,
          reportLocale: 'zh-CN',
          recipients: ['audit@exporter.com'],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    expect(host.querySelector('[data-readonly-banner="true"]')).not.toBeNull()
    for (const selector of [
      'button[data-action="generate-preview-link"]',
      'button[data-action="open-revoke-dialog"]',
      'button[data-action="add-recipient"]',
      'button[data-action="remove-recipient"]',
      'button[data-action="save-weekly-config"]',
      'button[data-action="send-test-weekly"]',
    ]) {
      const btn = host.querySelector<HTMLButtonElement>(selector)
      expect(btn, `只读态应存在控件 ${selector}`).not.toBeNull()
      expect(btn?.disabled, `只读态应禁用 ${selector}`).toBe(true)
      await act(async () => btn?.click())
    }
    expect(roFetch).not.toHaveBeenCalled()

    // 2) 500 故障保留全部草稿并支持重试 + 飞行中防连点互斥锁
    let resolveCreate!: (res: Response) => void
    const slowCreatePromise = new Promise<Response>((res) => {
      resolveCreate = res
    })

    const resilientFetch = vi
      .fn()
      // 第一次生成返回 500
      .mockResolvedValueOnce(jsonResponse(500, { error: 'DB_TRANSIENT_FAILURE' }))
      // 第二次重试使用挂起 Promise 验证防连点
      .mockImplementationOnce(() => slowCreatePromise)
      // 周报测试发送第一次返回 500，重试后返回 503 诚实摘要
      .mockResolvedValueOnce(jsonResponse(500, { error: 'WORKER_TIMEOUT' }))
      .mockResolvedValueOnce(jsonResponse(503, { code: 'MAILER_NOT_READY' }))
    vi.stubGlobal('fetch', resilientFetch)

    await mountWithIntl(
      'zh-CN',
      h(SharePreviewWorkbench, {
        locale: 'zh-CN',
        workspaceSummary: { ...EDITOR_WORKSPACE, scopeKey: 'ORG-11115511:USR-AAAAEE22:editor:resilience' },
        siteId: SITE_UUID,
        initialLinks: [],
        initialWeeklyConfig: {
          enabled: true,
          reportLocale: 'en',
          recipients: ['ops@exporter.com'],
        },
        autoFetch: false,
        nowMs: FIXED_NOW_MS,
      }),
    )

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-expiry-preset="14d"]')?.click())
    const noteInput = host.querySelector<HTMLInputElement>('input[data-field="preview-note"]')
    await act(async () => {
      if (noteInput) setNativeControlValue(noteInput, '展会平板离线核对草稿')
    })

    // 触发 500：表单备注与 14d 选项完整保留，出现重试按钮
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="generate-preview-link"]')?.click())
    expect(resilientFetch).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-preview-error="true"]')?.getAttribute('role')).toBe('alert')
    expect(noteInput?.value).toBe('展会平板离线核对草稿')
    expect(host.querySelector<HTMLButtonElement>('button[data-expiry-preset="14d"]')?.getAttribute('aria-pressed')).toBe('true')

    // 点击重试并在飞行中连续点击生成按钮 -> 防连点互斥锁确保只新增 1 次请求
    const retryPreviewBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-preview-action"]')
    const generateBtn = host.querySelector<HTMLButtonElement>('button[data-action="generate-preview-link"]')
    await act(async () => {
      retryPreviewBtn?.click()
      generateBtn?.click()
      generateBtn?.click()
    })
    expect(resilientFetch).toHaveBeenCalledTimes(2)
    expect(generateBtn?.getAttribute('aria-busy')).toBe('true')

    await act(async () => {
      resolveCreate(
        jsonResponse(201, {
          link: {
            id: LINK_UUID_NEW,
            url: 'https://preview.waimao.example/p/tok_14d_recovered',
            targetScope: 'draft',
            expiresIn: '14d',
            createdAt: '2026-12-17T12:10:00.000Z',
            expiresAt: '2026-12-31T12:10:00.000Z',
            note: '展会平板离线核对草稿',
          },
        }),
      )
    })
    expect(host.querySelector('[data-preview-error="true"]')).toBeNull()
    expect(host.querySelectorAll('[data-preview-link-item]').length).toBe(1)

    // 周报测试发送 500 -> 保稿可重试
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="send-test-weekly"]')?.click())
    expect(resilientFetch).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-weekly-error="true"]')?.getAttribute('role')).toBe('alert')
    expect(host.querySelectorAll('[data-recipient-chip]').length).toBe(1)
    expect(host.querySelector<HTMLButtonElement>('button[data-report-locale="en"]')?.getAttribute('aria-pressed')).toBe('true')

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="retry-weekly-action"]')?.click())
    expect(resilientFetch).toHaveBeenCalledTimes(4)
    expect(host.querySelector('[data-weekly-error="true"]')).toBeNull()
    expect(host.querySelector('[data-test-send-outcome="unconnected_preview"]')).not.toBeNull()
  })

  it('11. 触控目标 min-h-11（>=44px）、1440/390 双视口零横向溢出与英文界面零中文残留', async () => {
    const { SharePreviewWorkbench } = await importRouteModule<SharePreviewWorkbenchModule>('share-preview-workbench.tsx')
    const model = await importRouteModule<SharePreviewModelModule>('share-preview-model.ts')

    const longUrlLink = model.normalizePreviewLinkRecord(
      {
        id: LINK_UUID_ACTIVE,
        url: 'https://preview.waimao-enterprise.example/s/prv_long_token_segment_for_390px_mobile_wrap_verification_9876543210',
        targetScope: 'published',
        expiresIn: '14d',
        createdAt: '2026-12-17T10:00:00.000Z',
        expiresAt: '2026-12-31T10:00:00.000Z',
        note: ' North America Distributor Review Link ',
      },
      FIXED_NOW_MS,
    ) as PreviewLinkRecord

    for (const [locale, viewportMode] of [
      ['zh-CN', 'desktop'],
      ['en', 'mobile'],
    ] as const) {
      await mountWithIntl(
        locale,
        h(SharePreviewWorkbench, {
          locale,
          workspaceSummary: { ...EDITOR_WORKSPACE, scopeKey: `ORG-11115511:${locale}:${viewportMode}` },
          siteId: SITE_UUID,
          initialLinks: [longUrlLink],
          initialWeeklyConfig: {
            enabled: true,
            reportLocale: locale,
            recipients: ['international-merchandising-director@long-domain-exporter.example'],
          },
          autoFetch: false,
          viewportMode,
          nowMs: FIXED_NOW_MS,
        }),
      )

      const rootEl = host.querySelector<HTMLElement>('[data-workbench="share-preview-weekly"]')
      expect(rootEl).not.toBeNull()
      expect(rootEl?.getAttribute('data-viewport-mode')).toBe(viewportMode)
      expect(rootEl?.className).toContain('min-w-0')
      expect(host.innerHTML).toContain('[overflow-wrap:anywhere]')
      expect(host.innerHTML).not.toMatch(/\bw-\[(?:[4-9]\d{2}|\d{4,})px\]/)

      const controls = host.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea')
      expect(controls.length).toBeGreaterThanOrEqual(12)
      for (const ctrl of controls) {
        expect(ctrl.className, `${locale}/${viewportMode} 控件缺少 min-h-11：${ctrl.tagName}`).toContain('min-h-11')
      }

      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })
})
