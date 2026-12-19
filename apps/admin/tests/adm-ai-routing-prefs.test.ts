// @vitest-environment happy-dom
// ADM-AI-ROUTING-PREFS 独立验收锁测（J2-03 TDD 先红后锁）：
// 1. 独占路径边界与代码卫生：apps/admin/src/app/settings/ai/routing-prefs/** 文件齐全、纯同构模型无 'use client'、
//    Tokens v2 零硬编码色值（#hex / rgb / hsl）与零 100vw、双语 JSON 100% 递归对称、英文零中文、零内部规格/阻塞代号；
// 2. 无损 BigInt 人民币分值计算与 formatCnyAmount 格式化（覆盖超 Number.MAX_SAFE_INTEGER 大数无精度丢失）及 36 位 UUID 脱敏；
// 3. 7 类核心 AI 任务 × 4 档路由偏好 × 4 种运行状态 × 中英双语统一矩阵渲染，建站核心任务（site_generation）策略禁止硬拦截；
// 4. 超预算拦截硬性 DOM 契约（tr[data-route-state="blocked"]）与四态行内当前处置动作显式说明；
// 5. 平台密钥未配置诚实态（providerKeysConfigured: false）：全行显示“平台默认（未开通）” / "Platform default (not activated)"，
//    依然允许编辑保存偏好与单任务月预算上限并从 PUT /api/merchant/ai/routes 响应/重读数据中 1:1 回读；
// 6. 高危超限硬拦截原生 <dialog>（showModal + aria-labelledby，零冗余 role="dialog"/aria-modal）确认门禁与防重提交；
// 7. 保存失败保留草稿与一键重试、404/501/503 未接入诚实提示、403 只读角色禁用全部写控件；
// 8. 语义化无障碍表格（<caption> + <th scope="col"> + <th scope="row">）、全交互控件 min-h-11、响应式零横向溢出及 page/loading/error 边界。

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
const ROUTE_DIR = resolve(HERE, '../src/app/settings/ai/routing-prefs')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_UUID = '11111111-2222-4333-8444-555555555599'
const USER_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee88'
const RECEIPT_UUID = '99999999-8888-4777-8666-555555555544'

type AiRoutingTaskKey = 'inquiry_reply' | 'multilingual_translation' | 'site_generation' | 'social_content' | 'doc_parsing' | 'live_chat_cs' | 'weekly_report'

type AiRoutingPreference = 'quality' | 'balanced' | 'cost_saver' | 'pinned_model'
type AiRouteState = 'normal' | 'nearing_cap' | 'blocked' | 'fallback_unavailable'
type AiOverCapAction = 'downgrade' | 'block'

interface RoutingWorkspaceSummary {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly scopeKey: string
}

interface AiTaskRouteItem {
  readonly taskKey: AiRoutingTaskKey
  readonly preference: AiRoutingPreference
  readonly pinnedModelId: string | null
  readonly effectiveModelLabel: string | null
  readonly fallbackModelLabel: string | null
  readonly monthlyCapFen: bigint
  readonly usedThisMonthFen: bigint
  readonly overCapAction: AiOverCapAction
  readonly allowHardBlock: boolean
  readonly routeState: AiRouteState
  readonly primaryModelAvailable: boolean
}

interface AiRoutingWorkbenchSnapshot {
  readonly providerKeysConfigured: boolean
  readonly canManageRoutes: boolean
  readonly actorRole: string
  readonly billingCycle: string
  readonly updatedAtIso: string | null
  readonly receiptRef: string | null
  readonly tasks: readonly AiTaskRouteItem[]
}

type CnyParseResult =
  | { readonly ok: true; readonly fen: bigint }
  | { readonly ok: false; readonly reason: 'EMPTY' | 'NEGATIVE' | 'INVALID_FORMAT' | 'OVER_MAX' }

type RoutingFetchClient = (input: string, init?: RequestInit) => Promise<Response>

interface RoutingPrefsModelModule {
  readonly AI_ROUTING_API_ENDPOINTS: {
    readonly routes: '/api/merchant/ai/routes'
    readonly budgets: '/api/merchant/ai/budgets'
  }
  readonly AI_ROUTING_TASK_KEYS: readonly AiRoutingTaskKey[]
  readonly AI_ROUTING_PREFS: readonly AiRoutingPreference[]
  readonly AI_ROUTE_STATES: readonly AiRouteState[]
  readonly AI_OVER_CAP_ACTIONS: readonly AiOverCapAction[]
  readonly PINNED_MODEL_CATALOG: readonly {
    readonly id: string
    readonly label: string
    readonly tier: 'flagship' | 'balanced' | 'economy'
  }[]
  readonly allowsHardBlock: (taskKey: AiRoutingTaskKey, policyOverride?: boolean) => boolean
  readonly getSupportedOverCapActions: (taskKey: AiRoutingTaskKey, policyOverride?: boolean) => readonly AiOverCapAction[]
  readonly normalizeOverCapAction: (taskKey: AiRoutingTaskKey, rawAction: unknown, policyOverride?: boolean) => AiOverCapAction
  readonly parseFenValue: (raw: unknown, fallbackFen?: bigint) => bigint
  readonly parseCnyInputToFen: (rawInput: string) => CnyParseResult
  readonly formatCnyAmount: (fen: bigint) => string
  readonly formatFenToEditableYuan: (fen: bigint) => string
  readonly computeUsagePercentDisplay: (usedFen: bigint, capFen: bigint) => number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: 'WS' | 'OP' | 'RT') => string
  readonly buildRoutingWorkspaceSummary: (input: {
    readonly rawTenantId: string
    readonly rawUserId: string
    readonly locale?: EnabledAdminLocale
  }) => RoutingWorkspaceSummary
  readonly buildDefaultAiRoutingSnapshot: (overrides?: {
    readonly providerKeysConfigured?: boolean
    readonly canManageRoutes?: boolean
    readonly actorRole?: string
    readonly billingCycle?: string
    readonly updatedAtIso?: string | null
    readonly receiptRef?: string | null
    readonly taskOverrides?: Partial<Record<AiRoutingTaskKey, Partial<AiTaskRouteItem>>>
  }) => AiRoutingWorkbenchSnapshot
  readonly mergeRemoteRoutingAndBudgets: (routesPayload: unknown, budgetsPayload?: unknown, fallback?: AiRoutingWorkbenchSnapshot) => AiRoutingWorkbenchSnapshot
}

interface RoutingPrefsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary?: RoutingWorkspaceSummary
  readonly initialSnapshot?: AiRoutingWorkbenchSnapshot
  readonly autoFetch?: boolean
  readonly fetchClient?: RoutingFetchClient
}

interface RoutingPrefsWorkbenchModule {
  readonly RoutingPrefsWorkbench: ComponentType<RoutingPrefsWorkbenchProps>
}

interface SettingsAiRoutingPrefsPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importRouteModule<T>(fileName: string): Promise<T> {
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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function setNativeControlValue(el: HTMLInputElement | HTMLSelectElement, nextValue: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  descriptor?.set?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

const FORBIDDEN_INTERNAL_CODE_RE =
  /\b(?:UI-DK-\d+[a-z]?|UI-DX-\d+[a-z]?|D\d{2}|F\d{2}(?:\.\d+)?|B-\d{3}|RD\d+|OX\d+|A3-\d{2}|B2-\d{2}|C9-\d{2}|L09|L12)\b|[（(]R3[）)]|不展示写死假数|本地预览模拟|就绪（模拟）|绝不展示虚构成功率/

describe('ADM-AI-ROUTING-PREFS · 模型路由偏好矩阵、单任务月预算上限与超预算拦截/降级工作台', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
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

  it('1. 独占路径文件完备、纯同构模型无 use client、Tokens v2 零硬编码色值且双语 JSON 100% 递归对称零内部编号', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'routing-prefs-model.ts',
      'routing-prefs-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, file)), `缺少必需文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'routing-prefs-model.ts'), 'utf8')
    expect(stripComments(modelSrc)).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const workbenchSrc = readFileSync(join(ROUTE_DIR, 'routing-prefs-workbench.tsx'), 'utf8').trimStart()
    expect(workbenchSrc).toMatch(/^['"]use client['"]/)

    for (const entry of readdirSync(ROUTE_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const code = stripComments(readFileSync(join(ROUTE_DIR, entry), 'utf8'))
      expect(code, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${entry} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${entry} 禁止使用 100vw / w-screen 诱发横向溢出`).not.toMatch(/\b(?:100vw|w-screen)\b/)
      expect(code, `${entry} 禁止泄露内部规格或阻塞编号`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(35)

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 含中文残留: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en 泄露内部代号: ${k}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN 空文案: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄露内部代号: ${k}`).not.toMatch(FORBIDDEN_INTERNAL_CODE_RE)
    }
  })

  it('2. 无损 BigInt 人民币分值解析与 formatCnyAmount 格式化（超 MAX_SAFE_INTEGER 零浮点误差）及 36 位 UUID 全量脱敏', async () => {
    const model = await importRouteModule<RoutingPrefsModelModule>('routing-prefs-model.ts')

    expect(model.AI_ROUTING_API_ENDPOINTS).toEqual({
      routes: '/api/merchant/ai/routes',
      budgets: '/api/merchant/ai/budgets',
    })

    // 经典浮点陷阱 0.1 + 0.2 在 BigInt 分值域精确等于 30n (¥ 0.30)
    const p1 = model.parseCnyInputToFen('0.1')
    const p2 = model.parseCnyInputToFen('0.2')
    expect(p1).toEqual({ ok: true, fen: 10n })
    expect(p2).toEqual({ ok: true, fen: 20n })
    if (p1.ok && p2.ok) {
      expect(model.formatCnyAmount(p1.fen + p2.fen)).toBe('¥ 0.30')
    }

    expect(model.formatCnyAmount(0n)).toBe('¥ 0.00')
    expect(model.formatCnyAmount(1250n)).toBe('¥ 12.50')
    expect(model.parseCnyInputToFen('¥ 1,280.05')).toEqual({ ok: true, fen: 128005n })
    expect(model.formatCnyAmount(128005n)).toBe('¥ 1,280.05')

    // 超过 Number.MAX_SAFE_INTEGER (9_007_199_254_740_991) 的大额分值 1:1 零损耗往返
    const hugeParse = model.parseCnyInputToFen('90071992547409.93')
    expect(hugeParse).toEqual({ ok: true, fen: 9007199254740993n })
    expect(model.formatCnyAmount(9007199254740993n)).toBe('¥ 90,071,992,547,409.93')
    expect(model.formatFenToEditableYuan(9007199254740993n)).toBe('90071992547409.93')
    expect(model.parseFenValue('9007199254740993')).toBe(9007199254740993n)

    // 非法输入精确拦截
    expect(model.parseCnyInputToFen('   ')).toEqual({ ok: false, reason: 'EMPTY' })
    expect(model.parseCnyInputToFen('-12.00')).toEqual({ ok: false, reason: 'NEGATIVE' })
    expect(model.parseCnyInputToFen('18.999')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })
    expect(model.parseCnyInputToFen('abc')).toEqual({ ok: false, reason: 'INVALID_FORMAT' })

    expect(model.computeUsagePercentDisplay(45000n, 50000n)).toBe(90)
    expect(model.computeUsagePercentDisplay(0n, 0n)).toBe(0)

    // 36 位 UUID 全量脱敏
    expect(model.containsRawUuid(TENANT_UUID)).toBe(true)
    const summary = model.buildRoutingWorkspaceSummary({
      rawTenantId: TENANT_UUID,
      rawUserId: USER_UUID,
      locale: 'zh-CN',
    })
    expect(model.containsRawUuid(summary.workspaceRef)).toBe(false)
    expect(model.containsRawUuid(summary.operatorRef)).toBe(false)
    expect(model.containsRawUuid(summary.scopeKey)).toBe(false)
    expect(model.containsRawUuid(model.redactRawUuids(`receipt:${RECEIPT_UUID}`, 'RT'))).toBe(false)
  })

  it('3. 7 类核心 AI 任务 × 4 档路由偏好 × 4 种运行状态 × 双语统一矩阵渲染，建站核心任务强制禁止硬拦截', async () => {
    const model = await importRouteModule<RoutingPrefsModelModule>('routing-prefs-model.ts')
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    expect(model.AI_ROUTING_TASK_KEYS).toEqual([
      'inquiry_reply',
      'multilingual_translation',
      'site_generation',
      'social_content',
      'doc_parsing',
      'live_chat_cs',
      'weekly_report',
    ])
    expect(model.AI_ROUTING_PREFS).toEqual(['quality', 'balanced', 'cost_saver', 'pinned_model'])
    expect(model.AI_ROUTE_STATES).toEqual(['normal', 'nearing_cap', 'blocked', 'fallback_unavailable'])
    expect(model.AI_OVER_CAP_ACTIONS).toEqual(['downgrade', 'block'])

    // 建站核心任务策略不允许硬拦截
    expect(model.allowsHardBlock('site_generation')).toBe(false)
    expect(model.getSupportedOverCapActions('site_generation')).toEqual(['downgrade'])
    expect(model.normalizeOverCapAction('site_generation', 'block')).toBe('downgrade')
    for (const task of model.AI_ROUTING_TASK_KEYS.filter((k) => k !== 'site_generation')) {
      expect(model.allowsHardBlock(task)).toBe(true)
      expect(model.getSupportedOverCapActions(task)).toEqual(['downgrade', 'block'])
      expect(model.normalizeOverCapAction(task, 'block')).toBe('block')
    }

    // 参数化覆盖全部 4 档偏好 × 4 种运行状态 × 双语（7 类任务全量同表渲染）
    for (const locale of ['zh-CN', 'en'] as const) {
      for (let round = 0; round < 4; round++) {
        const taskOverrides: Partial<Record<AiRoutingTaskKey, Partial<AiTaskRouteItem>>> = {}
        model.AI_ROUTING_TASK_KEYS.forEach((taskKey, idx) => {
          const pref = model.AI_ROUTING_PREFS[(idx + round) % 4] as AiRoutingPreference
          const rawState = model.AI_ROUTE_STATES[(idx + round) % 4] as AiRouteState
          // site_generation 默认不允许硬拦截 blocked，其余 6 类任务完整覆盖 blocked 在内的 4 种状态
          const expectedState: AiRouteState = taskKey === 'site_generation' && rawState === 'blocked' ? 'nearing_cap' : rawState
          taskOverrides[taskKey] = {
            preference: pref,
            pinnedModelId: pref === 'pinned_model' ? 'mistral-large-eu' : null,
            monthlyCapFen: 60000n,
            usedThisMonthFen: expectedState === 'blocked' ? 62000n : expectedState === 'nearing_cap' ? 54000n : 18000n,
            overCapAction: taskKey === 'site_generation' ? 'downgrade' : expectedState === 'blocked' ? 'block' : 'downgrade',
            routeState: rawState,
            primaryModelAvailable: expectedState !== 'fallback_unavailable',
          }
        })

        const snapshot = model.buildDefaultAiRoutingSnapshot({
          providerKeysConfigured: true,
          canManageRoutes: true,
          taskOverrides,
        })

        await mountWithIntl(
          locale,
          h(RoutingPrefsWorkbench, {
            locale,
            initialSnapshot: snapshot,
            autoFetch: false,
          }),
        )

        const rows = host.querySelectorAll<HTMLTableRowElement>('tbody tr[data-task-key]')
        expect(rows.length).toBe(7)

        model.AI_ROUTING_TASK_KEYS.forEach((taskKey, idx) => {
          const rawState = model.AI_ROUTE_STATES[(idx + round) % 4] as AiRouteState
          const expectedState: AiRouteState = taskKey === 'site_generation' && rawState === 'blocked' ? 'nearing_cap' : rawState
          const rowEl = host.querySelector<HTMLTableRowElement>(`tr[data-task-key="${taskKey}"]`)
          expect(rowEl).not.toBeNull()
          expect(rowEl?.getAttribute('data-route-state')).toBe(expectedState)
          expect(rowEl?.querySelector(`[data-route-state-badge="${expectedState}"]`)).not.toBeNull()
        })

        // 建站任务行显式提示不可硬拦截策略且锁定为 downgrade
        const siteRow = host.querySelector<HTMLTableRowElement>('tr[data-task-key="site_generation"]')
        expect(siteRow?.querySelector('[data-policy-no-hard-block="true"]')).not.toBeNull()
        const siteActionSelect = siteRow?.querySelector<HTMLSelectElement>('select[data-field="over-cap-action"]')
        expect(siteActionSelect?.value).toBe('downgrade')
        expect(siteActionSelect?.disabled).toBe(true)

        if (locale === 'en') {
          expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        }
      }
    }
  })

  it('4. 硬性 DOM 验收契约：超预算拦截行携带 data-route-state="blocked" 并在行内显式说明当前已采取的处置动作', async () => {
    const model = await importRouteModule<RoutingPrefsModelModule>('routing-prefs-model.ts')
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    const snapshot = model.buildDefaultAiRoutingSnapshot({
      providerKeysConfigured: true,
      canManageRoutes: true,
      taskOverrides: {
        inquiry_reply: {
          preference: 'quality',
          monthlyCapFen: 50000n,
          usedThisMonthFen: 53500n,
          overCapAction: 'block',
          routeState: 'blocked',
        },
        site_generation: {
          preference: 'quality',
          monthlyCapFen: 80000n,
          usedThisMonthFen: 85000n,
          overCapAction: 'downgrade',
          routeState: 'nearing_cap',
        },
        doc_parsing: {
          preference: 'pinned_model',
          pinnedModelId: 'mistral-large-eu',
          monthlyCapFen: 40000n,
          usedThisMonthFen: 12000n,
          overCapAction: 'downgrade',
          routeState: 'fallback_unavailable',
          primaryModelAvailable: false,
        },
        live_chat_cs: {
          preference: 'balanced',
          monthlyCapFen: 60000n,
          usedThisMonthFen: 15000n,
          overCapAction: 'downgrade',
          routeState: 'normal',
        },
      },
    })

    await mountWithIntl('zh-CN', h(RoutingPrefsWorkbench, { locale: 'zh-CN', initialSnapshot: snapshot, autoFetch: false }))

    const blockedRow = host.querySelector<HTMLTableRowElement>('tr[data-task-key="inquiry_reply"][data-route-state="blocked"]')
    expect(blockedRow).not.toBeNull()
    const blockedActionText = blockedRow?.querySelector('[data-testid="applied-action-inquiry_reply"]')?.textContent ?? ''
    expect(blockedActionText).toMatch(/暂停|拦截/)

    const downgradedSiteActionText = host.querySelector('[data-testid="applied-action-site_generation"]')?.textContent ?? ''
    expect(downgradedSiteActionText).toMatch(/自动降级|经济/)

    const fallbackDocActionText = host.querySelector('[data-testid="applied-action-doc_parsing"]')?.textContent ?? ''
    expect(fallbackDocActionText).toMatch(/回退|备用/)

    // 英文同样具备显式处置动作说明
    await mountWithIntl('en', h(RoutingPrefsWorkbench, { locale: 'en', initialSnapshot: snapshot, autoFetch: false }))
    const enBlockedRow = host.querySelector<HTMLTableRowElement>('tr[data-task-key="inquiry_reply"][data-route-state="blocked"]')
    expect(enBlockedRow).not.toBeNull()
    const enBlockedActionText = enBlockedRow?.querySelector('[data-testid="applied-action-inquiry_reply"]')?.textContent ?? ''
    expect(enBlockedActionText.toLowerCase()).toMatch(/paused|intercepted|blocked/)
  })

  it('5. 平台密钥未开通诚实态：全行统一显示“平台默认（未开通）” / "Platform default (not activated)"，仍可编辑保存并 1:1 回读', async () => {
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    let serverRoutesState: {
      providerKeysConfigured: boolean
      canManageRoutes: boolean
      actorRole: string
      receiptRef: string
      routes: Array<{
        taskKey: string
        preference: string
        pinnedModelId: string | null
        overCapAction: string
      }>
    } = {
      providerKeysConfigured: false,
      canManageRoutes: true,
      actorRole: 'owner',
      receiptRef: RECEIPT_UUID,
      routes: [
        { taskKey: 'inquiry_reply', preference: 'balanced', pinnedModelId: null, overCapAction: 'downgrade' },
        { taskKey: 'multilingual_translation', preference: 'balanced', pinnedModelId: null, overCapAction: 'downgrade' },
        { taskKey: 'site_generation', preference: 'quality', pinnedModelId: null, overCapAction: 'downgrade' },
        { taskKey: 'social_content', preference: 'cost_saver', pinnedModelId: null, overCapAction: 'downgrade' },
        { taskKey: 'doc_parsing', preference: 'balanced', pinnedModelId: null, overCapAction: 'downgrade' },
        { taskKey: 'live_chat_cs', preference: 'balanced', pinnedModelId: null, overCapAction: 'downgrade' },
        { taskKey: 'weekly_report', preference: 'balanced', pinnedModelId: null, overCapAction: 'downgrade' },
      ],
    }

    let serverBudgetsState = {
      billingCycle: '2026-12',
      budgets: [
        { taskKey: 'inquiry_reply', monthlyCapFen: '50000', usedThisMonthFen: '12000' },
        { taskKey: 'multilingual_translation', monthlyCapFen: '40000', usedThisMonthFen: '8000' },
        { taskKey: 'site_generation', monthlyCapFen: '100000', usedThisMonthFen: '25000' },
        { taskKey: 'social_content', monthlyCapFen: '30000', usedThisMonthFen: '5000' },
        { taskKey: 'doc_parsing', monthlyCapFen: '35000', usedThisMonthFen: '4000' },
        { taskKey: 'live_chat_cs', monthlyCapFen: '60000', usedThisMonthFen: '15000' },
        { taskKey: 'weekly_report', monthlyCapFen: '20000', usedThisMonthFen: '2000' },
      ],
    }

    const calls: Array<{ url: string; method: string; body: unknown }> = []

    const fetchClient: RoutingFetchClient = vi.fn(async (url, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ url, method, body: parsedBody })

      if (url === '/api/merchant/ai/routes' && method === 'GET') {
        return jsonResponse(200, serverRoutesState)
      }
      if (url === '/api/merchant/ai/budgets' && method === 'GET') {
        return jsonResponse(200, serverBudgetsState)
      }
      if (url === '/api/merchant/ai/routes' && method === 'PUT') {
        const incoming = (
          parsedBody as {
            routes: Array<{
              taskKey: AiRoutingTaskKey
              preference: AiRoutingPreference
              pinnedModelId: string | null
              monthlyCapFen: string
              overCapAction: AiOverCapAction
            }>
          }
        ).routes
        serverRoutesState = {
          ...serverRoutesState,
          routes: incoming.map((item) => ({
            taskKey: item.taskKey,
            preference: item.preference,
            pinnedModelId: item.pinnedModelId,
            overCapAction: item.overCapAction,
          })),
        }
        serverBudgetsState = {
          ...serverBudgetsState,
          budgets: incoming.map((item) => {
            const prev = serverBudgetsState.budgets.find((b) => b.taskKey === item.taskKey)
            return {
              taskKey: item.taskKey,
              monthlyCapFen: item.monthlyCapFen,
              usedThisMonthFen: prev?.usedThisMonthFen ?? '0',
            }
          }),
        }
        return jsonResponse(200, {
          ...serverRoutesState,
          billingCycle: serverBudgetsState.billingCycle,
          routes: incoming.map((item) => {
            const prev = serverBudgetsState.budgets.find((b) => b.taskKey === item.taskKey)
            return {
              ...item,
              usedThisMonthFen: prev?.usedThisMonthFen ?? '0',
            }
          }),
        })
      }
      return jsonResponse(404, { error: 'NOT_FOUND' })
    })

    await mountWithIntl('zh-CN', h(RoutingPrefsWorkbench, { locale: 'zh-CN', autoFetch: true, fetchClient }))

    expect(host.querySelector('[data-testid="provider-keys-unactivated-banner"]')).not.toBeNull()
    for (const taskKey of [
      'inquiry_reply',
      'multilingual_translation',
      'site_generation',
      'social_content',
      'doc_parsing',
      'live_chat_cs',
      'weekly_report',
    ] as const) {
      expect(host.querySelector(`[data-testid="effective-route-${taskKey}"]`)?.textContent?.trim()).toBe('平台默认（未开通）')
    }
    expect(RAW_UUID_RE.test(host.innerHTML)).toBe(false)

    // 修改 inquiry_reply 为 pinned_model + 指定模型 mistral-large-eu + 月预算 1580.50 元
    const inquiryPrefSelect = host.querySelector<HTMLSelectElement>('select[data-field="preference"][data-task="inquiry_reply"]')
    expect(inquiryPrefSelect).not.toBeNull()
    await act(async () => {
      if (inquiryPrefSelect) setNativeControlValue(inquiryPrefSelect, 'pinned_model')
    })

    const inquiryPinnedSelect = host.querySelector<HTMLSelectElement>('select[data-field="pinned-model"][data-task="inquiry_reply"]')
    expect(inquiryPinnedSelect).not.toBeNull()
    await act(async () => {
      if (inquiryPinnedSelect) setNativeControlValue(inquiryPinnedSelect, 'mistral-large-eu')
    })

    const inquiryCapInput = host.querySelector<HTMLInputElement>('input[data-field="monthly-cap"][data-task="inquiry_reply"]')
    await act(async () => {
      if (inquiryCapInput) setNativeControlValue(inquiryCapInput, '1580.50')
    })

    // 修改 weekly_report 为 cost_saver + 超大无损 BigInt 月预算 90071992547409.93 元
    const reportPrefSelect = host.querySelector<HTMLSelectElement>('select[data-field="preference"][data-task="weekly_report"]')
    const reportCapInput = host.querySelector<HTMLInputElement>('input[data-field="monthly-cap"][data-task="weekly_report"]')
    await act(async () => {
      if (reportPrefSelect) setNativeControlValue(reportPrefSelect, 'cost_saver')
      if (reportCapInput) setNativeControlValue(reportCapInput, '90071992547409.93')
    })

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-routes"]')
    expect(saveBtn?.disabled).toBe(false)
    await act(async () => {
      saveBtn?.click()
    })

    const putCall = calls.find((c) => c.url === '/api/merchant/ai/routes' && c.method === 'PUT')
    expect(putCall).toBeDefined()
    const sentRoutes = (putCall?.body as { routes: Array<Record<string, unknown>> }).routes
    const sentInquiry = sentRoutes.find((r) => r.taskKey === 'inquiry_reply')
    const sentReport = sentRoutes.find((r) => r.taskKey === 'weekly_report')
    expect(sentInquiry).toMatchObject({
      taskKey: 'inquiry_reply',
      preference: 'pinned_model',
      pinnedModelId: 'mistral-large-eu',
      monthlyCapFen: '158050',
      overCapAction: 'downgrade',
    })
    expect(sentReport).toMatchObject({
      taskKey: 'weekly_report',
      preference: 'cost_saver',
      monthlyCapFen: '9007199254740993',
      overCapAction: 'downgrade',
    })

    // 1:1 回读校验且生效路由依然诚实显示“平台默认（未开通）”
    expect(host.querySelector('[data-testid="save-success-banner"]')).not.toBeNull()
    expect(host.querySelector<HTMLSelectElement>('select[data-field="preference"][data-task="inquiry_reply"]')?.value).toBe('pinned_model')
    expect(host.querySelector<HTMLSelectElement>('select[data-field="pinned-model"][data-task="inquiry_reply"]')?.value).toBe('mistral-large-eu')
    expect(host.querySelector<HTMLInputElement>('input[data-field="monthly-cap"][data-task="inquiry_reply"]')?.value).toBe('1580.50')
    expect(host.querySelector<HTMLInputElement>('input[data-field="monthly-cap"][data-task="weekly_report"]')?.value).toBe('90071992547409.93')
    expect(host.textContent).toContain('¥ 1,580.50')
    expect(host.textContent).toContain('¥ 90,071,992,547,409.93')
    expect(host.querySelector('[data-testid="effective-route-inquiry_reply"]')?.textContent?.trim()).toBe('平台默认（未开通）')

    // 英文模式下同样诚实展示 "Platform default (not activated)" 并回读已保存配置
    await mountWithIntl('en', h(RoutingPrefsWorkbench, { locale: 'en', autoFetch: true, fetchClient }))
    expect(host.querySelector('[data-testid="effective-route-inquiry_reply"]')?.textContent?.trim()).toBe('Platform default (not activated)')
    expect(host.querySelector<HTMLSelectElement>('select[data-field="preference"][data-task="inquiry_reply"]')?.value).toBe('pinned_model')
  })

  it('6. 月预算输入校验、切换至高危“超出后拦截”时的原生 <dialog> 确认门禁（零冗余 role/aria-modal）与防重提交', async () => {
    const model = await importRouteModule<RoutingPrefsModelModule>('routing-prefs-model.ts')
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    let resolvePut: ((res: Response) => void) | null = null
    const putCalls: unknown[] = []
    const fetchClient: RoutingFetchClient = vi.fn((url, init) => {
      if (url === '/api/merchant/ai/routes' && (init?.method ?? 'GET').toUpperCase() === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}'))
        putCalls.push(body)
        return new Promise<Response>((resolveResponse) => {
          resolvePut = resolveResponse
        })
      }
      return Promise.resolve(jsonResponse(404, {}))
    })

    const initialSnapshot = model.buildDefaultAiRoutingSnapshot({
      providerKeysConfigured: true,
      canManageRoutes: true,
    })

    await mountWithIntl(
      'zh-CN',
      h(RoutingPrefsWorkbench, {
        locale: 'zh-CN',
        initialSnapshot,
        autoFetch: false,
        fetchClient,
      }),
    )

    // 1) 输入非法金额并失焦，触发无障碍 aria-invalid="true" 且阻止提交
    const socialCapInput = host.querySelector<HTMLInputElement>('input[data-field="monthly-cap"][data-task="social_content"]')
    expect(socialCapInput).not.toBeNull()
    await act(async () => {
      if (socialCapInput) {
        setNativeControlValue(socialCapInput, '-50')
        socialCapInput.dispatchEvent(new Event('blur', { bubbles: true }))
      }
    })
    expect(socialCapInput?.getAttribute('aria-invalid')).toBe('true')
    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-routes"]')
    await act(async () => {
      saveBtn?.click()
    })
    expect(putCalls.length).toBe(0)

    // 2) 修正为合法金额 680.00 并将 social_content 切换为高危“超出后拦截 (block)”
    const socialActionSelect = host.querySelector<HTMLSelectElement>('select[data-field="over-cap-action"][data-task="social_content"]')
    await act(async () => {
      if (socialCapInput) {
        setNativeControlValue(socialCapInput, '680.00')
        socialCapInput.dispatchEvent(new Event('blur', { bubbles: true }))
      }
      if (socialActionSelect) setNativeControlValue(socialActionSelect, 'block')
    })
    expect(socialCapInput?.getAttribute('aria-invalid')).not.toBe('true')

    // 点击保存弹出原生 <dialog> 确认弹窗
    await act(async () => {
      saveBtn?.click()
    })
    const confirmDialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog="confirm-hard-block"]')
    expect(confirmDialog).not.toBeNull()
    expect(confirmDialog?.open).toBe(true)
    expect(confirmDialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(confirmDialog?.hasAttribute('role')).toBe(false)
    expect(confirmDialog?.hasAttribute('aria-modal')).toBe(false)
    expect(putCalls.length).toBe(0)

    // 点击取消：0 写请求发出，草稿保留为 block
    const cancelDialogBtn = confirmDialog?.querySelector<HTMLButtonElement>('button[data-action="cancel-hard-block-save"]')
    await act(async () => {
      cancelDialogBtn?.click()
    })
    expect(confirmDialog?.open).toBe(false)
    expect(putCalls.length).toBe(0)
    expect(socialActionSelect?.value).toBe('block')

    // 再次点击保存并在弹窗中连续双击确认：严格防重提交（仅发出 1 次 PUT）
    await act(async () => {
      saveBtn?.click()
    })
    const confirmSaveBtn = confirmDialog?.querySelector<HTMLButtonElement>('button[data-action="confirm-hard-block-save"]')
    expect(confirmSaveBtn).not.toBeNull()
    await act(async () => {
      confirmSaveBtn?.click()
      confirmSaveBtn?.click()
    })
    expect(putCalls.length).toBe(1)

    await act(async () => {
      const submittedRoutes = (putCalls[0] as { routes: unknown[] }).routes
      resolvePut?.(
        jsonResponse(200, {
          providerKeysConfigured: true,
          canManageRoutes: true,
          routes: submittedRoutes,
        }),
      )
    })

    expect(confirmDialog?.open).toBe(false)
    expect(host.querySelector('[data-testid="save-success-banner"]')).not.toBeNull()
    expect(host.querySelector<HTMLSelectElement>('select[data-field="over-cap-action"][data-task="social_content"]')?.value).toBe('block')
  })

  it('7. 保存失败保留未提交草稿并支持重试，遇 404/501/503 诚实展示未接入提示绝不伪造成功', async () => {
    const model = await importRouteModule<RoutingPrefsModelModule>('routing-prefs-model.ts')
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    let putAttempt = 0
    const fetchClient: RoutingFetchClient = vi.fn(async (url, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url === '/api/merchant/ai/routes' && method === 'PUT') {
        putAttempt += 1
        if (putAttempt === 1) {
          return jsonResponse(503, { error: 'UPSTREAM_UNAVAILABLE' })
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { routes: unknown[] }
        return jsonResponse(200, {
          providerKeysConfigured: false,
          canManageRoutes: true,
          routes: parsed.routes,
        })
      }
      return jsonResponse(501, { error: 'NOT_IMPLEMENTED' })
    })

    await mountWithIntl(
      'zh-CN',
      h(RoutingPrefsWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: model.buildDefaultAiRoutingSnapshot({ providerKeysConfigured: false }),
        autoFetch: false,
        fetchClient,
      }),
    )

    const prefSelect = host.querySelector<HTMLSelectElement>('select[data-field="preference"][data-task="multilingual_translation"]')
    const capInput = host.querySelector<HTMLInputElement>('input[data-field="monthly-cap"][data-task="multilingual_translation"]')
    await act(async () => {
      if (prefSelect) setNativeControlValue(prefSelect, 'quality')
      if (capInput) setNativeControlValue(capInput, '888.80')
    })

    // 首次保存返回 503：展示错误告警，绝不伪造成功，且保留用户未提交草稿
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="save-routes"]')?.click()
    })
    expect(putAttempt).toBe(1)
    expect(host.querySelector('[data-testid="save-error-banner"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="save-success-banner"]')).toBeNull()
    expect(prefSelect?.value).toBe('quality')
    expect(capInput?.value).toBe('888.80')

    // 点击错误条内的一键重试按钮：第二次 PUT 返回 200，成功回读
    const retrySaveBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-save"]')
    expect(retrySaveBtn).not.toBeNull()
    await act(async () => {
      retrySaveBtn?.click()
    })
    expect(putAttempt).toBe(2)
    expect(host.querySelector('[data-testid="save-error-banner"]')).toBeNull()
    expect(host.querySelector('[data-testid="save-success-banner"]')).not.toBeNull()
    expect(prefSelect?.value).toBe('quality')
    expect(capInput?.value).toBe('888.80')

    // 验证初次加载遇 501 未接入时诚实展示未接入横幅与重试加载按钮
    const unconnectedFetch: RoutingFetchClient = vi.fn(async () => jsonResponse(501, { error: 'NOT_IMPLEMENTED' }))
    await mountWithIntl('zh-CN', h(RoutingPrefsWorkbench, { locale: 'zh-CN', autoFetch: true, fetchClient: unconnectedFetch }))
    expect(host.querySelector('[data-testid="service-unconnected-banner"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="retry-load"]')).not.toBeNull()
  })

  it('8. 403 只读角色门禁：禁用全部写控件与保存按钮，0 次写请求发出', async () => {
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    let putCount = 0
    const forbiddenFetch: RoutingFetchClient = vi.fn(async (_url, init) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'PUT') {
        putCount += 1
      }
      return jsonResponse(403, { error: 'FORBIDDEN_READONLY_ROLE' })
    })

    await mountWithIntl('zh-CN', h(RoutingPrefsWorkbench, { locale: 'zh-CN', autoFetch: true, fetchClient: forbiddenFetch }))

    expect(host.querySelector('[data-testid="readonly-role-banner"]')).not.toBeNull()

    const controls = host.querySelectorAll<HTMLInputElement | HTMLSelectElement>('tbody input, tbody select')
    expect(controls.length).toBeGreaterThanOrEqual(14)
    for (const ctrl of controls) {
      expect(ctrl.disabled).toBe(true)
    }

    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-routes"]')
    expect(saveBtn?.disabled).toBe(true)
    await act(async () => {
      saveBtn?.click()
    })
    expect(putCount).toBe(0)
  })

  it('9. 无障碍语义化表格（<caption> + <th scope="col"> + <th scope="row">）、全交互控件 min-h-11 与响应式零横向溢出容器', async () => {
    const model = await importRouteModule<RoutingPrefsModelModule>('routing-prefs-model.ts')
    const { RoutingPrefsWorkbench } = await importRouteModule<RoutingPrefsWorkbenchModule>('routing-prefs-workbench.tsx')

    await mountWithIntl(
      'zh-CN',
      h(RoutingPrefsWorkbench, {
        locale: 'zh-CN',
        initialSnapshot: model.buildDefaultAiRoutingSnapshot({
          providerKeysConfigured: true,
          taskOverrides: {
            inquiry_reply: { preference: 'pinned_model', pinnedModelId: 'qwen-plus-intl-sg' },
          },
        }),
        autoFetch: false,
      }),
    )

    const table = host.querySelector('table')
    expect(table).not.toBeNull()
    const caption = table?.querySelector('caption')
    expect(caption).not.toBeNull()
    expect((caption?.textContent ?? '').trim().length).toBeGreaterThan(4)

    const region = table?.closest('section, [role="region"]')
    expect(region).not.toBeNull()
    expect(region?.getAttribute('aria-labelledby')).toBe(caption?.id)
    expect(region?.className).toContain('max-w-full')
    expect(region?.className).toContain('min-w-0')

    const colHeaders = table?.querySelectorAll('thead th[scope="col"]') ?? []
    expect(colHeaders.length).toBe(5)

    const rowHeaders = table?.querySelectorAll('tbody th[scope="row"]') ?? []
    expect(rowHeaders.length).toBe(7)

    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, input')
    expect(interactiveControls.length).toBeGreaterThanOrEqual(20)
    for (const el of interactiveControls) {
      expect(el.className, `${el.tagName} 缺少 min-h-11 触控高度`).toContain('min-h-11')
    }
  })

  it('10. 服务端 page.tsx 会话守卫、未开通演示租户 LocalDemoNotice 门禁与 36 位 UUID 零泄露', async () => {
    const pageMod = await importRouteModule<SettingsAiRoutingPrefsPageModule>('page.tsx')
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_UUID, userId: USER_UUID })

    // 1) 未开通本地演示会话 -> LocalDemoNotice
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mountWithIntl('zh-CN', demoTree)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(RAW_UUID_RE.test(host.innerHTML)).toBe(false)

    // 2) 正常商户会话 -> AppShell + RoutingPrefsWorkbench + 返回设置导航且零原始 UUID
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, { providerKeysConfigured: false, canManageRoutes: true, routes: [] })),
    )
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveTree = await pageMod.default()
    expect(liveTree.props.current).toBe('/settings/ai/routing-prefs')
    await mountWithIntl('zh-CN', liveTree)
    expect(host.querySelector('a[href="/settings"]')).not.toBeNull()
    expect(host.querySelector('table')).not.toBeNull()
    expect(RAW_UUID_RE.test(host.innerHTML)).toBe(false)
  })

  it('11. loading.tsx 与 error.tsx 路由边界满足无障碍骨架屏、>=44px 重试恢复与防堆栈凭据泄露', async () => {
    const loadingMod = await importRouteModule<{ default: ComponentType }>('loading.tsx')
    const errorMod = await importRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = host.querySelector('[data-route-state="loading"]')
    expect(loadingRegion).not.toBeNull()
    expect(loadingRegion?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const reset = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@10.0.0.8/prod SELECT api_key FROM llm_keys'), {
      digest: 'ROUTING_ERR_01',
      stack: 'Error: leaked\n    at /srv/internal/ai-keys.ts:19:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyErr, reset }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('llm_keys')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })
})
