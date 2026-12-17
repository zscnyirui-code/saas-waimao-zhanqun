// @vitest-environment happy-dom
// ADM-MODEL-CONSENT-UI 独立验收锁测（J2-03 TDD 先红后锁再绿 · P1）：
// 1. 独占物理路径边界：仅新增 apps/admin/src/app/settings/model/consent/**，零改动既有 /settings/model/page.tsx 与全局 messages/*.json；
//    纯同构领域模型零 'use client' / 零 Node 专属依赖；Tokens v2 零硬编码十六进制色值 / 零 rgb() / 零任意像素字号 / 零 100vw；
//    原生 <dialog> + showModal() + aria-labelledby 零冗余 role="dialog" / aria-modal；全交互控件 min-h-11（>=44px）；
// 2. 双语对称与文案卫生：messages.zh-CN.json 与 messages.en.json 100% 递归键集对称、英文零中文残留、全量零内部规格/画框编号泄露；
// 3. 同意书正文、数据处理范围（企业内部资料处理 INTERNAL / 买家询盘辅助处理 PERSONAL）与 Owner 专属签署闭环：
//    读取 GET /api/model-consent，未勾选确认项拦截提交（0 请求发出、aria-invalid="true"、聚焦复选框），签署 POST /api/model-consent 成功后
//    展示签署人及按租户时区（如 Asia/Shanghai、America/New_York）精准格式化的签署时间回执；
// 4. 严格角色边界：admin / member / viewer 进入时切换为只读成员视角（未签提示请联系工作区所有者签署，已签展示回执），DOM 严格 0 写操作入口；
// 5. 版本升级重签硬门禁：当最新要求版本高于已签署版本（如 1.2 -> 1.3）时必定触发醒目升级重签提示与变更摘要，并将依赖境内同意书的模型能力标记为受限待重签；
// 6. 原生 <dialog> 撤回二次确认与受影响任务路由清单：取消时 0 请求发出；确认 POST /api/model-consent/withdraw 成功后进入 revoked 状态，
//    列出全部受影响且已自动停用境内模型选项的七类任务清单，并提供 /settings/model 核对入口；
// 7. 法务草案未定稿诚实拦截（documentDraftPending === true）、501/404 未接入诚实态、500 重试恢复态、1440/390 双视口零横向溢出与 36 位 UUID 全量脱敏。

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
const ADMIN_SRC = resolve(HERE, '../src')
const ROUTE_DIR = resolve(ADMIN_SRC, 'app/settings/model/consent')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555555'
const OWNER_USER_UUID = '22222222-3333-4444-8555-666666666666'
const CONSENT_RECORD_UUID = '33333333-4444-4555-8666-777777777777'
const REVOKER_USER_UUID = '44444444-5555-4666-8777-888888888888'

type ConsentActorRole = 'owner' | 'admin' | 'member' | 'viewer'
type ModelConsentLifecycleState = 'unsigned' | 'signed' | 'upgrade_required' | 'revoked'
type ConsentDataScope = 'INTERNAL' | 'PERSONAL'
type ConsentTaskKey = 'site' | 'assistant' | 'reply' | 'chat' | 'image' | 'video' | 'check'
type ConsentShortRefPrefix = 'CNS' | 'ORG' | 'ACT' | 'REF'

interface ConsentWorkspaceAccountSummary {
  readonly workspaceShortRef: string
  readonly accountShortRef: string
  readonly scopeKey: string
}

interface ConsentActorAccess {
  readonly actorRole: ConsentActorRole
  readonly isOwner: boolean
  readonly isReadOnlyMember: boolean
  readonly canSign: boolean
  readonly canWithdraw: boolean
}

interface NormalizedAffectedTaskItem {
  readonly taskKey: ConsentTaskKey
  readonly dataScope: ConsentDataScope
  readonly domesticProvider: string
  readonly domesticEndpointCode: string
  readonly domesticOptionAvailable: boolean
}

interface NormalizedModelConsentSnapshot {
  readonly consentShortRef: string | null
  readonly state: ModelConsentLifecycleState
  readonly requiredVersion: string
  readonly signedVersion: string | null
  readonly upgradeRequired: boolean
  readonly documentDraftPending: boolean
  readonly tenantTimeZone: string
  readonly dataScopes: readonly ConsentDataScope[]
  readonly coveredProviders: readonly string[]
  readonly signerDisplay: string | null
  readonly signedAtIso: string | null
  readonly revokedByDisplay: string | null
  readonly revokedAtIso: string | null
  readonly documentClauses: readonly string[]
  readonly versionChangeSummary: readonly string[]
  readonly affectedTasks: readonly NormalizedAffectedTaskItem[]
  readonly access: ConsentActorAccess
}

type ModelConsentHttpResolution =
  | { readonly kind: 'ready'; readonly snapshot: NormalizedModelConsentSnapshot }
  | { readonly kind: 'unconnected'; readonly httpStatus: number }
  | { readonly kind: 'error'; readonly httpStatus: number }

interface ModelConsentModelModule {
  readonly MODEL_CONSENT_API_ENDPOINTS: {
    readonly consent: string
    readonly withdraw: string
    readonly modelRoutingOverviewHref: string
    readonly settingsHomeHref: string
  }
  readonly CONSENT_TASK_KEYS: readonly ConsentTaskKey[]
  readonly CONSENT_DATA_SCOPES: readonly ConsentDataScope[]
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortConsentRef: (rawId: string, prefix?: ConsentShortRefPrefix) => string
  readonly redactRawUuids: (value: string, prefix?: ConsentShortRefPrefix) => string
  readonly buildConsentAccountSummary: (input: {
    readonly rawTenantId: string
    readonly rawUserId: string
    readonly locale?: string
  }) => ConsentWorkspaceAccountSummary
  readonly compareConsentVersions: (a: string, b: string) => -1 | 0 | 1
  readonly formatTimestampInTenantTimeZone: (isoTimestamp: string | null | undefined, tenantTimeZone: string, locale: EnabledAdminLocale) => string | null
  readonly normalizeModelConsentSnapshot: (payload: unknown) => NormalizedModelConsentSnapshot
  readonly resolveModelConsentFromHttp: (httpStatus: number, payload: unknown) => ModelConsentHttpResolution
}

interface ModelConsentWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly accountSummary: ConsentWorkspaceAccountSummary
  readonly initialSnapshot?: NormalizedModelConsentSnapshot | null
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface ModelConsentWorkbenchModule {
  readonly ModelConsentWorkbench: ComponentType<ModelConsentWorkbenchProps>
}

interface SettingsModelConsentPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadConsentModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ROUTE_DIR, fileName))) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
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

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('ADM-MODEL-CONSENT-UI · 商户后台境内数据处理同意书专页（签署 / 版本升级重签 / 成员只读 / 撤回影响清单）', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchMock = vi.fn()

  beforeEach(() => {
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)
    fetchMock.mockReset()
    activeLocale = 'zh-CN'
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
  })

  async function mount(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    await act(async () => {
      root.render(withIntl(locale, node))
    })
    await flushEffects()
  }

  it('1. 独占目录文件齐全、纯同构模型零客户端污染、Tokens v2 零硬编码色值、原生 dialog 零冗余 ARIA，且双语 100% 递归对称零内部编号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'model-consent-model.ts',
      'model-consent-withdraw-dialog.tsx',
      'model-consent-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'model-consent-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/from\s+['"]node:/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const dialogSrc = stripComments(readFileSync(join(ROUTE_DIR, 'model-consent-withdraw-dialog.tsx'), 'utf8'))
    expect(dialogSrc).toContain('<dialog')
    expect(dialogSrc).toContain('showModal')
    expect(dialogSrc).toContain('aria-labelledby')
    expect(dialogSrc).not.toMatch(/role\s*=\s*['"]dialog['"]/)
    expect(dialogSrc).not.toMatch(/aria-modal\s*=/)

    const codeFiles = readdirSync(ROUTE_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(6)
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(ROUTE_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(code, `${file} 禁止 100vw 导致横向溢出`).not.toContain('100vw')
      expect(code, `${file} 禁止非语义 Tailwind 色板`).not.toMatch(
        /\b(?:bg|text|border)-(?:slate|gray|zinc|red|amber|yellow|emerald|green|blue|indigo|violet)-\d{2,3}\b/,
      )
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(55)

    const forbiddenInternalCodeRe =
      /\b(?:UI-DX-\d+[a-z]?|F08(?:\.\d+)?|D42|UP12R?|MEMBER12R?|MEMBER13P?|SIGNED13|WITH13|REVOKED13|B-0\d{2}|H1-\d{2}|J2-\d{2})\b|本地预览模拟|原型演示/i

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en:${key} 禁止泄露内部规格或画框编号`).not.toMatch(forbiddenInternalCodeRe)
    }
    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN:${key} 不能为空`).not.toBe('')
      expect(val, `zh-CN:${key} 禁止泄露内部规格或画框编号`).not.toMatch(forbiddenInternalCodeRe)
    }
  })

  it('2. 纯同构领域模型：语义版本升级判定、租户时区时间戳格式化、七类任务影响推导与 36 位 UUID 全量脱敏', async () => {
    const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')

    expect(model.MODEL_CONSENT_API_ENDPOINTS.consent).toBe('/api/model-consent')
    expect(model.MODEL_CONSENT_API_ENDPOINTS.withdraw).toBe('/api/model-consent/withdraw')
    expect(model.MODEL_CONSENT_API_ENDPOINTS.modelRoutingOverviewHref).toBe('/settings/model')
    expect(model.CONSENT_TASK_KEYS).toEqual(['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'])
    expect(model.CONSENT_DATA_SCOPES).toEqual(['INTERNAL', 'PERSONAL'])

    expect(model.compareConsentVersions('1.3', '1.2')).toBe(1)
    expect(model.compareConsentVersions('v1.3', '1.2')).toBe(1)
    expect(model.compareConsentVersions('1.3', 'v1.3')).toBe(0)
    expect(model.compareConsentVersions('1.2', '1.3')).toBe(-1)

    // 即使后端误传 status: 'signed'，只要 requiredVersion 高于 signedVersion（1.2 -> 1.3），必须强制判定为 upgrade_required
    const upgraded = model.normalizeModelConsentSnapshot({
      id: CONSENT_RECORD_UUID,
      status: 'signed',
      requiredVersion: '1.3',
      signedVersion: '1.2',
      signedBy: `Owner ${OWNER_USER_UUID}`,
      signedAt: '2026-12-10T02:30:05.000Z',
      tenantTimeZone: 'Asia/Shanghai',
      actorRole: 'owner',
      documentDraftPending: false,
    })
    expect(upgraded.state).toBe('upgrade_required')
    expect(upgraded.upgradeRequired).toBe(true)
    expect(upgraded.affectedTasks).toHaveLength(7)
    expect(upgraded.affectedTasks.every((t) => t.domesticOptionAvailable === false)).toBe(true)
    expect(model.containsRawUuid(upgraded.consentShortRef ?? '')).toBe(false)
    expect(model.containsRawUuid(upgraded.signerDisplay ?? '')).toBe(false)

    // 租户时区精确格式化：同一 UTC 时间在 Asia/Shanghai (+08:00) 与 America/New_York (-05:00) 准确转换
    const shanghaiDisplay = model.formatTimestampInTenantTimeZone('2026-12-17T02:30:05.000Z', 'Asia/Shanghai', 'zh-CN')
    const newYorkDisplay = model.formatTimestampInTenantTimeZone('2026-12-17T02:30:05.000Z', 'America/New_York', 'en')
    expect(shanghaiDisplay).toContain('2026-12-17 10:30:05')
    expect(shanghaiDisplay).toContain('Asia/Shanghai')
    expect(newYorkDisplay).toContain('2026-12-16 21:30:05')
    expect(newYorkDisplay).toContain('America/New_York')

    const summary = model.buildConsentAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: OWNER_USER_UUID,
      locale: 'zh-CN',
    })
    expect(model.containsRawUuid(summary.workspaceShortRef)).toBe(false)
    expect(model.containsRawUuid(summary.accountShortRef)).toBe(false)
    expect(model.containsRawUuid(summary.scopeKey)).toBe(false)

    expect(model.resolveModelConsentFromHttp(501, {}).kind).toBe('unconnected')
    expect(model.resolveModelConsentFromHttp(404, {}).kind).toBe('unconnected')
    expect(model.resolveModelConsentFromHttp(500, { error: 'db crash' }).kind).toBe('error')
  })

  it('3. 服务端入口 page.tsx 与 loading.tsx / error.tsx 路由边界满足会话鉴权、UUID 零泄露、无障碍骨架屏与错误重试防泄露规范', async () => {
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: OWNER_USER_UUID })
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        status: 'unsigned',
        requiredVersion: '1.3',
        actorRole: 'owner',
        tenantTimeZone: 'Asia/Shanghai',
        documentDraftPending: false,
      }),
    )

    const pageMod = await loadConsentModule<SettingsModelConsentPageModule>('page.tsx')
    const tree = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    await mount('zh-CN', tree)

    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.querySelector('a[href="/settings/model"]')).not.toBeNull()
    expect(host.querySelector('a[href="/settings"]')).not.toBeNull()

    // loading.tsx 边界校验
    const loadingMod = await loadConsentModule<{ default: () => Promise<ReactElement> | ReactElement }>('loading.tsx')
    const loadingNode = await loadingMod.default()
    await mount('zh-CN', loadingNode)
    const loadingSection = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingSection.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // error.tsx 边界校验（绝不泄露 SQL 凭据、堆栈或 UUID）
    const errorMod = await loadConsentModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/consent ${TENANT_UUID}`), {
      digest: TENANT_UUID,
      stack: 'Error: secret-frame\n    at /srv/internal/consent-repo.ts:88:12',
    })
    await mount('en', h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(mustQuery(host, '[data-route-state="error"]')).toBeTruthy()
    expect(mustQuery(host, '[role="alert"]')).toBeTruthy()
    expect(host.querySelector('main')).toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('secret-frame')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetFn).toHaveBeenCalledTimes(1)
    expect(mustQuery<HTMLAnchorElement>(host, 'a[data-route-action="home"]').getAttribute('href')).toBe('/settings/model')
  })

  it.each(['zh-CN', 'en'] as const)(
    '4. %s · Owner 签署流程：展示内部资料与买家询盘双范围、未勾选确认拦截 0 请求并播报错误、签署成功后按租户时区展示回执',
    async (locale) => {
      const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')
      const { ModelConsentWorkbench } = await loadConsentModule<ModelConsentWorkbenchModule>('model-consent-workbench.tsx')
      const accountSummary = model.buildConsentAccountSummary({
        rawTenantId: TENANT_UUID,
        rawUserId: OWNER_USER_UUID,
        locale,
      })

      fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/model-consent' && method === 'GET') {
          return jsonResponse(200, {
            status: 'unsigned',
            requiredVersion: '1.3',
            signedVersion: null,
            actorRole: 'owner',
            tenantTimeZone: 'Asia/Shanghai',
            documentDraftPending: false,
            providers: ['deepseek', 'dashscope'],
          })
        }
        if (url === '/api/model-consent' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          expect(body).toEqual({
            version: '1.3',
            dataLevels: ['INTERNAL', 'PERSONAL'],
            providers: ['deepseek', 'dashscope'],
            acknowledged: true,
          })
          return jsonResponse(200, {
            id: CONSENT_RECORD_UUID,
            status: 'signed',
            requiredVersion: '1.3',
            signedVersion: '1.3',
            actorRole: 'owner',
            tenantTimeZone: 'Asia/Shanghai',
            documentDraftPending: false,
            signedBy: 'Lin Mei (Workspace Owner)',
            signedAt: '2026-12-17T03:15:00.000Z',
            providers: ['deepseek', 'dashscope'],
          })
        }
        return jsonResponse(404, {})
      })

      await mount(locale, h(ModelConsentWorkbench, { locale, accountSummary, autoFetch: true }))

      const readyRoot = mustQuery<HTMLElement>(host, '[data-consent-view="ready"]')
      expect(readyRoot.getAttribute('data-consent-state')).toBe('unsigned')
      expect(readyRoot.getAttribute('data-actor-role')).toBe('owner')

      // 展示两类受覆盖的数据处理范围（INTERNAL 企业内部资料 + PERSONAL 买家询盘辅助处理）
      expect(mustQuery(host, '[data-scope-key="INTERNAL"]')).toBeTruthy()
      expect(mustQuery(host, '[data-scope-key="PERSONAL"]')).toBeTruthy()
      expect(mustQuery(host, '[data-testid="consent-clauses-list"]').querySelectorAll('li').length).toBeGreaterThanOrEqual(3)

      // 未勾选确认复选框直接提交：0 次 POST 请求，复选框标记 aria-invalid="true" 并聚焦，渲染错误提示
      const checkbox = mustQuery<HTMLInputElement>(host, '[data-testid="consent-ack-checkbox"]')
      const signBtn = mustQuery<HTMLButtonElement>(host, 'button[data-consent-action="submit-sign"]')
      expect(signBtn.className).toContain('min-h-11')
      expect(checkbox.getAttribute('aria-invalid')).toBe('false')

      await act(async () => {
        signBtn.click()
      })
      expect(fetchMock).toHaveBeenCalledTimes(1) // 仅初始 GET，0 次 POST
      expect(checkbox.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(checkbox)
      expect(mustQuery(host, '[data-testid="consent-ack-error"]')).toBeTruthy()

      // 勾选确认后正式签署
      await act(async () => {
        checkbox.click()
      })
      expect(checkbox.checked).toBe(true)
      expect(checkbox.getAttribute('aria-invalid')).toBe('false')

      await act(async () => {
        signBtn.click()
      })
      await flushEffects()

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(mustQuery<HTMLElement>(host, '[data-consent-view="ready"]').getAttribute('data-consent-state')).toBe('signed')
      expect(mustQuery(host, '[data-testid="consent-signer-value"]').textContent).toContain('Lin Mei')
      // 2026-12-17T03:15:00.000Z 在 Asia/Shanghai 租户时区下应格式化为 2026-12-17 11:15:00 (Asia/Shanghai)
      const signedAtText = mustQuery(host, '[data-testid="consent-signed-at-value"]').textContent ?? ''
      expect(signedAtText).toContain('2026-12-17 11:15:00')
      expect(signedAtText).toContain('Asia/Shanghai')

      // 已签生效后，七类任务境内选项可用，且出现撤回入口按钮
      const taskItems = host.querySelectorAll('[data-task-key]')
      expect(taskItems.length).toBe(7)
      for (const item of taskItems) {
        expect(item.getAttribute('data-domestic-available')).toBe('true')
      }
      expect(mustQuery<HTMLButtonElement>(host, 'button[data-consent-action="open-withdraw"]').className).toContain('min-h-11')
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it.each([
    { role: 'admin' as const, state: 'unsigned' as const, locale: 'zh-CN' as const },
    { role: 'member' as const, state: 'unsigned' as const, locale: 'en' as const },
    { role: 'viewer' as const, state: 'signed' as const, locale: 'zh-CN' as const },
  ])('5. 角色边界 ($role / $state / $locale)：非 Owner 进入只读成员视角，严格 0 写操作入口', async ({ role, state, locale }) => {
    const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')
    const { ModelConsentWorkbench } = await loadConsentModule<ModelConsentWorkbenchModule>('model-consent-workbench.tsx')
    const accountSummary = model.buildConsentAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: OWNER_USER_UUID,
      locale,
    })

    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        status: state,
        requiredVersion: '1.3',
        signedVersion: state === 'signed' ? '1.3' : null,
        signedBy: state === 'signed' ? 'Workspace Owner' : null,
        signedAt: state === 'signed' ? '2026-12-16T08:00:00.000Z' : null,
        actorRole: role,
        tenantTimeZone: 'Asia/Shanghai',
        documentDraftPending: false,
      }),
    )

    await mount(locale, h(ModelConsentWorkbench, { locale, accountSummary, autoFetch: true }))

    const rootView = mustQuery<HTMLElement>(host, '[data-consent-view="ready"]')
    expect(rootView.getAttribute('data-actor-role')).toBe(role)
    expect(rootView.getAttribute('data-readonly-member')).toBe('true')

    const memberBanner = mustQuery<HTMLElement>(host, '[data-testid="consent-member-readonly-banner"]')
    if (state === 'unsigned') {
      if (locale === 'zh-CN') {
        expect(memberBanner.textContent).toContain('请联系工作区所有者签署')
      } else {
        expect(memberBanner.textContent?.toLowerCase()).toContain('contact the workspace owner to sign')
      }
    } else {
      expect(mustQuery(host, '[data-testid="consent-signed-at-value"]').textContent).toContain('2026-12-16 16:00:00')
    }

    // 严格 0 写操作入口（无签署表单、无确认复选框、无签署按钮、无撤回按钮、无撤回弹窗）
    expect(host.querySelector('[data-testid="consent-sign-form"]')).toBeNull()
    expect(host.querySelector('[data-testid="consent-ack-checkbox"]')).toBeNull()
    expect(host.querySelector('button[data-consent-action="submit-sign"]')).toBeNull()
    expect(host.querySelector('button[data-consent-action="open-withdraw"]')).toBeNull()
    expect(host.querySelector('[data-testid="consent-withdraw-dialog"]')).toBeNull()
  })

  it('6. 版本升级重签硬门禁（1.2 -> 1.3）：必定显示醒目重签提示与版本变更摘要，未重签前境内能力受限，Owner 重签后恢复生效', async () => {
    const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')
    const { ModelConsentWorkbench } = await loadConsentModule<ModelConsentWorkbenchModule>('model-consent-workbench.tsx')
    const accountSummary = model.buildConsentAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: OWNER_USER_UUID,
      locale: 'zh-CN',
    })

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/model-consent' && method === 'GET') {
        return jsonResponse(200, {
          id: CONSENT_RECORD_UUID,
          requiredVersion: '1.3',
          signedVersion: '1.2',
          signedBy: 'Chen Wei (Owner)',
          signedAt: '2026-10-01T04:00:00.000Z',
          actorRole: 'owner',
          tenantTimeZone: 'Asia/Shanghai',
          documentDraftPending: false,
          versionChangeSummary: [
            '新增商品展示短视频生成任务的境内直连处理边界说明',
            '明确买方询盘双向脱敏映射表仅保留于平台隔离内存，不随请求出境或落盘供应商',
          ],
        })
      }
      if (url === '/api/model-consent' && method === 'POST') {
        return jsonResponse(200, {
          id: CONSENT_RECORD_UUID,
          status: 'signed',
          requiredVersion: '1.3',
          signedVersion: '1.3',
          signedBy: 'Chen Wei (Owner)',
          signedAt: '2026-12-17T06:00:00.000Z',
          actorRole: 'owner',
          tenantTimeZone: 'Asia/Shanghai',
          documentDraftPending: false,
        })
      }
      return jsonResponse(404, {})
    })

    await mount('zh-CN', h(ModelConsentWorkbench, { locale: 'zh-CN', accountSummary, autoFetch: true }))

    const rootView = mustQuery<HTMLElement>(host, '[data-consent-view="ready"]')
    expect(rootView.getAttribute('data-consent-state')).toBe('upgrade_required')

    const upgradeBanner = mustQuery<HTMLElement>(host, '[data-testid="consent-upgrade-banner"]')
    expect(upgradeBanner.textContent).toContain('1.2')
    expect(upgradeBanner.textContent).toContain('1.3')
    expect(upgradeBanner.getAttribute('data-domestic-capability-status')).toBe('restricted-pending-resign')

    const changeItems = mustQuery(host, '[data-testid="consent-upgrade-changes"]').querySelectorAll('li')
    expect(changeItems.length).toBe(2)
    expect(changeItems[0]?.textContent).toContain('短视频')

    // 重签完成前，全部七类依赖境内同意书的模型能力处于受限待重签状态
    const tasksBefore = host.querySelectorAll('[data-task-key]')
    expect(tasksBefore.length).toBe(7)
    for (const item of tasksBefore) {
      expect(item.getAttribute('data-domestic-available')).toBe('false')
      expect(item.getAttribute('data-task-domestic-status')).toBe('restricted-pending-resign')
    }

    // Owner 勾选并完成 1.3 版重签
    const checkbox = mustQuery<HTMLInputElement>(host, '[data-testid="consent-ack-checkbox"]')
    const signBtn = mustQuery<HTMLButtonElement>(host, 'button[data-consent-action="submit-sign"]')
    await act(async () => checkbox.click())
    await act(async () => signBtn.click())
    await flushEffects()

    expect(mustQuery<HTMLElement>(host, '[data-consent-view="ready"]').getAttribute('data-consent-state')).toBe('signed')
    expect(host.querySelector('[data-testid="consent-upgrade-banner"]')).toBeNull()
    for (const item of host.querySelectorAll('[data-task-key]')) {
      expect(item.getAttribute('data-domestic-available')).toBe('true')
    }
  })

  it('7. 原生 <dialog> 撤回二次确认：取消时 0 请求发出，确认撤回后进入 revoked 状态并列出受影响停用任务清单与 /settings/model 核对入口', async () => {
    const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')
    const { ModelConsentWorkbench } = await loadConsentModule<ModelConsentWorkbenchModule>('model-consent-workbench.tsx')
    const accountSummary = model.buildConsentAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: OWNER_USER_UUID,
      locale: 'zh-CN',
    })

    const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal')

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/model-consent' && method === 'GET') {
        return jsonResponse(200, {
          id: CONSENT_RECORD_UUID,
          status: 'signed',
          requiredVersion: '1.3',
          signedVersion: '1.3',
          signedBy: 'Lin Mei (Owner)',
          signedAt: '2026-12-15T01:00:00.000Z',
          actorRole: 'owner',
          tenantTimeZone: 'Asia/Shanghai',
          documentDraftPending: false,
        })
      }
      if (url === '/api/model-consent/withdraw' && method === 'POST') {
        return jsonResponse(200, {
          id: CONSENT_RECORD_UUID,
          status: 'revoked',
          requiredVersion: '1.3',
          signedVersion: '1.3',
          signedBy: 'Lin Mei (Owner)',
          signedAt: '2026-12-15T01:00:00.000Z',
          revokedBy: `Lin Mei (${REVOKER_USER_UUID})`,
          revokedAt: '2026-12-17T07:45:30.000Z',
          actorRole: 'owner',
          tenantTimeZone: 'Asia/Shanghai',
          documentDraftPending: false,
        })
      }
      return jsonResponse(404, {})
    })

    await mount('zh-CN', h(ModelConsentWorkbench, { locale: 'zh-CN', accountSummary, autoFetch: true }))

    // 打开撤回确认原生 <dialog>
    const openWithdrawBtn = mustQuery<HTMLButtonElement>(host, 'button[data-consent-action="open-withdraw"]')
    await act(async () => openWithdrawBtn.click())

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog[data-testid="consent-withdraw-dialog"]')
    expect(showModalSpy).toHaveBeenCalledTimes(1)
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute('role')).toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBeNull()
    const labelledById = dialog.getAttribute('aria-labelledby')
    expect(labelledById).toBeTruthy()
    expect(document.getElementById(labelledById ?? '')?.textContent?.trim()).not.toBe('')
    expect(mustQuery(dialog, '[data-testid="withdraw-preview-tasks"]').querySelectorAll('li').length).toBe(7)

    // 点击取消：关闭弹窗且 0 次撤回写请求发出
    const cancelBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-withdraw-action="cancel"]')
    expect(cancelBtn.className).toContain('min-h-11')
    await act(async () => cancelBtn.click())
    expect(dialog.open).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1) // 仅初始 GET，0 次 withdraw POST
    expect(mustQuery<HTMLElement>(host, '[data-consent-view="ready"]').getAttribute('data-consent-state')).toBe('signed')

    // 再次打开并确认撤回
    await act(async () => openWithdrawBtn.click())
    expect(dialog.open).toBe(true)
    const confirmBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-withdraw-action="confirm"]')
    expect(confirmBtn.className).toContain('min-h-11')
    await act(async () => confirmBtn.click())
    await flushEffects()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mustQuery<HTMLElement>(host, '[data-consent-view="ready"]').getAttribute('data-consent-state')).toBe('revoked')

    // 撤回生效时间按租户时区格式化（2026-12-17T07:45:30.000Z -> 15:45:30 Asia/Shanghai），且 UUID 已脱敏
    const revokedAtText = mustQuery(host, '[data-testid="consent-revoked-at-value"]').textContent ?? ''
    expect(revokedAtText).toContain('2026-12-17 15:45:30')
    expect(revokedAtText).toContain('Asia/Shanghai')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 展示受影响且已自动停用境内模型选项的七类任务清单，并提供 /settings/model 核对入口
    const revokedCard = mustQuery<HTMLElement>(host, '[data-testid="revoked-affected-tasks-card"]')
    const disabledTasks = revokedCard.querySelectorAll('[data-task-domestic-status="disabled"]')
    expect(disabledTasks.length).toBe(7)
    for (const item of disabledTasks) {
      expect(item.getAttribute('data-domestic-available')).toBe('false')
    }
    const verifyLink = mustQuery<HTMLAnchorElement>(revokedCard, 'a[data-testid="verify-model-routing-link"]')
    expect(verifyLink.getAttribute('href')).toBe('/settings/model')
    expect(verifyLink.className).toContain('min-h-11')
  })

  it('8. 法务正式定稿未下发（documentDraftPending === true）：诚实标注“条款草案待法务定稿”且硬拦截正式签署（0 请求发出）', async () => {
    const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')
    const { ModelConsentWorkbench } = await loadConsentModule<ModelConsentWorkbenchModule>('model-consent-workbench.tsx')
    const accountSummary = model.buildConsentAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: OWNER_USER_UUID,
      locale: 'zh-CN',
    })

    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        status: 'unsigned',
        requiredVersion: '1.3',
        actorRole: 'owner',
        tenantTimeZone: 'Asia/Shanghai',
        documentDraftPending: true,
      }),
    )

    await mount('zh-CN', h(ModelConsentWorkbench, { locale: 'zh-CN', accountSummary, autoFetch: true }))

    const pendingNotice = mustQuery<HTMLElement>(host, '[data-testid="consent-draft-pending-notice"]')
    expect(pendingNotice.textContent).toContain('条款草案待法务定稿')

    const signBtn = mustQuery<HTMLButtonElement>(host, 'button[data-consent-action="submit-sign"]')
    expect(signBtn.disabled).toBe(true)
    expect(signBtn.getAttribute('aria-disabled')).toBe('true')

    const form = mustQuery<HTMLFormElement>(host, '[data-testid="consent-sign-form"]')
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(fetchMock).toHaveBeenCalledTimes(1) // 严格 0 次 POST 请求
  })

  it('9. 501 未接入诚实态、500 错误可重试恢复态，以及 1440 / 390 双视口触控尺寸与全量 UUID 脱敏核验', async () => {
    const model = await loadConsentModule<ModelConsentModelModule>('model-consent-model.ts')
    const { ModelConsentWorkbench } = await loadConsentModule<ModelConsentWorkbenchModule>('model-consent-workbench.tsx')
    const accountSummary = model.buildConsentAccountSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: OWNER_USER_UUID,
      locale: 'zh-CN',
    })

    // 先验证 501 未接入诚实态
    fetchMock.mockResolvedValueOnce(jsonResponse(501, { error: 'Not implemented' }))
    await mount('zh-CN', h(ModelConsentWorkbench, { locale: 'zh-CN', accountSummary, autoFetch: true }))
    const unconnectedView = mustQuery<HTMLElement>(host, '[data-consent-view="unconnected"]')
    expect(unconnectedView.querySelector('a[href="/settings/model"]')).not.toBeNull()

    // 再验证 500 错误态 -> 点击重试按钮恢复为 ready 态，且全量脱敏
    let attempt = 0
    fetchMock.mockImplementation(async () => {
      attempt += 1
      if (attempt === 1) {
        return jsonResponse(500, { error: `DB timeout for tenant ${TENANT_UUID}` })
      }
      return jsonResponse(200, {
        id: CONSENT_RECORD_UUID,
        status: 'signed',
        requiredVersion: '1.3',
        signedVersion: '1.3',
        signedBy: `Owner (${OWNER_USER_UUID})`,
        signedAt: '2026-12-17T02:00:00.000Z',
        actorRole: 'owner',
        tenantTimeZone: 'Asia/Shanghai',
        documentDraftPending: false,
        clauses: [`条款引用标识 ${CONSENT_RECORD_UUID} 已归档备案。`],
      })
    })

    for (const viewportMode of ['desktop', 'mobile'] as const) {
      attempt = 0
      await mount(
        'zh-CN',
        h(ModelConsentWorkbench, {
          key: `vp-${viewportMode}`,
          locale: 'zh-CN',
          accountSummary,
          autoFetch: true,
          viewportMode,
        }),
      )

      const errorView = mustQuery<HTMLElement>(host, '[data-consent-view="error"]')
      expect(mustQuery(errorView, '[role="alert"]')).toBeTruthy()
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      const retryBtn = mustQuery<HTMLButtonElement>(errorView, 'button[data-consent-action="retry-load"]')
      expect(retryBtn.className).toContain('min-h-11')
      await act(async () => retryBtn.click())
      await flushEffects()

      expect(mustQuery<HTMLElement>(host, '[data-consent-view="ready"]').getAttribute('data-consent-state')).toBe('signed')
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
      expect(host.innerHTML).not.toContain('100vw')

      for (const control of host.querySelectorAll<HTMLElement>('button, a')) {
        expect(control.className, `视口 ${viewportMode} 交互控件必须满足 min-h-11 触控高度`).toContain('min-h-11')
      }
    }
  })
})
