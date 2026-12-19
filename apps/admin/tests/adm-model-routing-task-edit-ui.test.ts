// @vitest-environment happy-dom
// ADM-MODEL-ROUTING-TASK-EDIT-UI（UI-DX-06b · P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径边界与代码卫生：apps/admin/src/app/settings/model/routing/** 下 page.tsx、loading.tsx、error.tsx、
//    task-routing-matrix-model.ts、task-route-card.tsx、task-routing-matrix-workbench.tsx、messages.zh-CN.json、
//    messages.en.json 齐全；Tokens v2 语义类零硬编码 hex/rgb/hsl 与非语义色板；中英双语键 100% 对称、英文零中文、零内部代号；
// 2. 七类任务 × 五态 = 34 精确组合领域模型与参数化渲染（site / assistant / reply / chat / image / video / check × R / EDIT / OK / BUDGET / BLOCK，
//    其中 site 不支持 BLOCK 共 1×4 + 6×5 = 34 组合）：site 传入 BLOCK 显式拒绝；BLOCK 态绝不渲染保存按钮；EDIT 态精确展示单价与月度估价差额；
//    BUDGET 态展示预算缺口并提供 /wallet 跳转链接；OK 态展示旧模型 → 新模型对比及服务端确认回执编号与时间；全交互控件 min-h-11（>=44px）；
// 3. 服务端页面边界：requireSession()、isUnprovisionedLocalDemoSession() -> LocalDemoNotice、AppShell(current="/settings/model/routing")、
//    返回 /settings/model 链接、DOM 零 36 位原始 UUID 泄露，以及 loading.tsx / error.tsx 无障碍与防堆栈泄露；
// 4. PUT /api/model-routing/tasks/[task] 权威确认与 B-005 诚实降级：仅当 HTTP 2xx 且返回合法确认 JSON（task + confirmedEndpointKey + receiptRef + confirmedAt）
//    才进入 OK 态；503/404/网络异常或残缺响应绝不伪造 OK，保留草稿选型并以 role="alert" 诚实提示未确认。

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
const ROUTING_DIR = resolve(HERE, '../src/app/settings/model/routing')
const UUID_V4_LIKE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type RoutingTaskKey = 'site' | 'assistant' | 'reply' | 'chat' | 'image' | 'video' | 'check'
type RoutingCardState = 'R' | 'EDIT' | 'OK' | 'BUDGET' | 'BLOCK'
type RouteBlockReasonCode = 'CONSENT_REQUIRED' | 'ELIGIBILITY_REQUIRED' | 'EVAL_THRESHOLD_UNMET'

const ALL_TASKS: readonly RoutingTaskKey[] = ['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check']
const ALL_STATES: readonly RoutingCardState[] = ['R', 'EDIT', 'OK', 'BUDGET', 'BLOCK']

const EXPECTED_34_COMBINATIONS: readonly { readonly task: RoutingTaskKey; readonly state: RoutingCardState }[] = ALL_TASKS.flatMap((task) =>
  ALL_STATES.filter((state) => !(task === 'site' && state === 'BLOCK')).map((state) => ({ task, state })),
)

interface SavedRouteReceipt {
  readonly previousEndpointKey: string
  readonly previousModelLabel: string
  readonly confirmedEndpointKey: string
  readonly confirmedModelLabel: string
  readonly receiptRef: string
  readonly confirmedAt: string
}

interface TaskRouteCardViewModel {
  readonly task: RoutingTaskKey
  readonly state: RoutingCardState
  readonly currentEndpointKey: string
  readonly currentModelLabel: string
  readonly candidateEndpointKey: string
  readonly candidateModelLabel: string
  readonly formattedCurrentUnitPrice: string
  readonly formattedCandidateUnitPrice: string
  readonly formattedUnitPriceDelta: string
  readonly formattedMonthlyCostDelta: string
  readonly formattedEstimatedMonthlyCost: string
  readonly formattedBudgetCap: string
  readonly formattedBudgetShortfall: string
  readonly budgetShortfallCents: number
  readonly blockReason: RouteBlockReasonCode | null
  readonly savedReceipt: SavedRouteReceipt | null
}

interface TaskRoutingModelModule {
  readonly ROUTING_TASK_KEYS: readonly RoutingTaskKey[]
  readonly ROUTING_CARD_STATES: readonly RoutingCardState[]
  readonly VALID_TASK_STATE_COMBINATIONS: readonly { readonly task: RoutingTaskKey; readonly state: RoutingCardState }[]
  readonly isTaskStateSupported: (task: RoutingTaskKey, state: RoutingCardState) => boolean
  readonly getSupportedStatesForTask: (task: RoutingTaskKey) => readonly RoutingCardState[]
  readonly assertSupportedTaskState: (task: RoutingTaskKey, state: RoutingCardState) => void
  readonly formatUnitPriceMicros4: (microsUsd: number, currency?: 'USD') => string
  readonly formatSignedUnitDeltaMicros4: (deltaMicrosUsd: number, currency?: 'USD') => string
  readonly formatUsdCents2: (cents: number, currency?: 'USD') => string
  readonly formatSignedUsdCentsDelta2: (deltaCents: number, currency?: 'USD') => string
  readonly sanitizeReceiptDisplayValue: (raw: string) => string
  readonly buildTaskRouteCardViewModel: (input: {
    readonly task: RoutingTaskKey
    readonly state: RoutingCardState
    readonly currentEndpointKey?: string
    readonly candidateEndpointKey?: string
    readonly taskMonthlyBudgetCapCents?: number
    readonly domesticConsentActive?: boolean
    readonly restrictedVendorEligible?: boolean
    readonly savedReceipt?: SavedRouteReceipt | null
  }) => TaskRouteCardViewModel
}

interface TaskRouteCardProps {
  readonly locale: EnabledAdminLocale
  readonly task: RoutingTaskKey
  readonly state: RoutingCardState
  readonly currentEndpointKey?: string
  readonly candidateEndpointKey?: string
  readonly taskMonthlyBudgetCapCents?: number
  readonly domesticConsentActive?: boolean
  readonly restrictedVendorEligible?: boolean
  readonly savedReceipt?: SavedRouteReceipt | null
  readonly saving?: boolean
  readonly unconfirmedSaveError?: 'GATEWAY_UNAVAILABLE' | 'NETWORK_ERROR' | 'UNCONFIRMED_PAYLOAD' | null
  readonly onEnterEdit?: (task: RoutingTaskKey) => void
  readonly onSelectCandidate?: (task: RoutingTaskKey, endpointKey: string) => void
  readonly onCancelEdit?: (task: RoutingTaskKey) => void
  readonly onSave?: (task: RoutingTaskKey, candidateEndpointKey: string) => void | Promise<void>
}

interface TaskRouteCardModule {
  readonly TaskRouteCard: ComponentType<TaskRouteCardProps>
}

interface TaskRoutingMatrixWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly domesticConsentActive?: boolean
  readonly restrictedVendorEligible?: boolean
  readonly liveGatewayConnected?: boolean
}

interface TaskRoutingMatrixWorkbenchModule {
  readonly TaskRoutingMatrixWorkbench: ComponentType<TaskRoutingMatrixWorkbenchProps>
}

interface SettingsModelRoutingPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadRoutingModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ROUTING_DIR, fileName))) as T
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

describe('ADM-MODEL-ROUTING-TASK-EDIT-UI · /settings/model/routing 七类任务模型路由编辑矩阵（UI-DX-06b）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)
    activeLocale = 'zh-CN'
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

  async function mount(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    await act(async () => {
      root.render(withIntl(locale, node))
    })
  }

  it('1. 独占目录文件齐全、Tokens v2 零硬编码色值，且双语消息 100% 键对称、英文零中文、零内部代号泄露', () => {
    expect(EXPECTED_34_COMBINATIONS).toHaveLength(34)

    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'task-routing-matrix-model.ts',
      'task-route-card.tsx',
      'task-routing-matrix-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(ROUTING_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const errorSrc = readFileSync(join(ROUTING_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeFiles = readdirSync(ROUTING_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(6)
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(ROUTING_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(code, `${file} 禁止非语义 Tailwind 色板`).not.toMatch(
        /\b(?:bg|text|border)-(?:slate|gray|zinc|red|amber|yellow|emerald|green|blue|indigo|violet)-\d{2,3}\b/,
      )
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTING_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTING_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(35)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const forbiddenLeakRe = /\b(?:UI-DX-06a|UI-DX-06b|UI-DX-05|UI-DX-02|F08\.3|FRZ09|D42|B-005|B-010|H1-09|H1-13|H1-15|H1-22|NOFALL|R3)\b|模拟|原型演示/
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `${key} 禁止向可见文案泄露内部代号`).not.toMatch(forbiddenLeakRe)
    }
  })

  it('2. 领域模型精确生成 34 种 (task, state) 组合、显式排除/拒绝 site×BLOCK，并采用整数微美元/美分格式化与 UUID 脱敏', async () => {
    const model = await loadRoutingModule<TaskRoutingModelModule>('task-routing-matrix-model.ts')

    expect(model.ROUTING_TASK_KEYS).toEqual(['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'])
    expect(model.ROUTING_CARD_STATES).toEqual(['R', 'EDIT', 'OK', 'BUDGET', 'BLOCK'])
    expect(model.VALID_TASK_STATE_COMBINATIONS).toHaveLength(34)
    expect(model.VALID_TASK_STATE_COMBINATIONS).toEqual(EXPECTED_34_COMBINATIONS)

    expect(model.isTaskStateSupported('site', 'BLOCK')).toBe(false)
    expect(model.getSupportedStatesForTask('site')).toEqual(['R', 'EDIT', 'OK', 'BUDGET'])
    for (const nonSite of ['assistant', 'reply', 'chat', 'image', 'video', 'check'] as const) {
      expect(model.isTaskStateSupported(nonSite, 'BLOCK')).toBe(true)
      expect(model.getSupportedStatesForTask(nonSite)).toEqual(['R', 'EDIT', 'OK', 'BUDGET', 'BLOCK'])
    }

    expect(() => model.assertSupportedTaskState('site', 'BLOCK')).toThrow(RangeError)
    expect(() => model.buildTaskRouteCardViewModel({ task: 'site', state: 'BLOCK' })).toThrow(RangeError)

    expect(model.formatUnitPriceMicros4(2_500)).toBe('USD 0.0025')
    expect(model.formatSignedUnitDeltaMicros4(2_000)).toBe('+USD 0.0020')
    expect(model.formatSignedUnitDeltaMicros4(-500)).toBe('-USD 0.0005')
    expect(model.formatSignedUnitDeltaMicros4(0)).toBe('USD 0.0000')
    expect(model.formatUsdCents2(1_850)).toBe('USD 18.50')
    expect(model.formatSignedUsdCentsDelta2(600)).toBe('+USD 6.00')
    expect(model.formatSignedUsdCentsDelta2(-250)).toBe('-USD 2.50')

    const sanitized = model.sanitizeReceiptDisplayValue('rcpt-11111111-2222-4333-8444-555555555555')
    expect(sanitized).not.toMatch(UUID_V4_LIKE_RE)
  })

  describe('3. 参数化覆盖全部 34 种 (task, state) 卡片变体及 site×BLOCK 拒绝边界', () => {
    it.each(EXPECTED_34_COMBINATIONS)('TaskRouteCard 精确渲染 $task × $state（零 UUID、控件 >=44px、状态专属契约严格成立）', async ({ task, state }) => {
      const { TaskRouteCard } = await loadRoutingModule<TaskRouteCardModule>('task-route-card.tsx')

      await mount('zh-CN', h(TaskRouteCard, { locale: 'zh-CN', task, state }))

      const card = mustQuery<HTMLElement>(host, `article[data-task-key="${task}"][data-card-state="${state}"]`)
      expect(mustQuery(card, `[data-state-badge="${state}"]`).textContent?.trim()).not.toBe('')
      expect(mustQuery(card, '[data-current-model]').textContent?.trim()).not.toBe('')
      expect(mustQuery(card, '[data-current-unit-price]').textContent ?? '').toMatch(/\bUSD \d+\.\d{4}\b/)
      expect(host.innerHTML).not.toMatch(UUID_V4_LIKE_RE)

      // 所有交互控件满足 min-h-11 (>=44px)
      const controls = card.querySelectorAll<HTMLElement>('button, select, a[data-action-link="true"]')
      expect(controls.length).toBeGreaterThanOrEqual(1)
      for (const ctrl of controls) {
        expect(ctrl.className, `${task}×${state} 控件缺少 min-h-11`).toContain('min-h-11')
      }

      if (state === 'R') {
        mustQuery<HTMLButtonElement>(card, 'button[data-route-card-action="enter-edit"]')
        expect(card.querySelector('[data-route-card-action="save"]')).toBeNull()
        expect(card.querySelector('button[type="submit"]')).toBeNull()
      } else if (state === 'EDIT') {
        mustQuery<HTMLFormElement>(card, `form[data-testid="task-route-form-${task}"]`)
        mustQuery<HTMLSelectElement>(card, `select[data-testid="candidate-model-select-${task}"]`)
        const deltaPanel = mustQuery<HTMLElement>(card, '[data-testid="cost-delta-panel"]')
        expect(mustQuery(deltaPanel, '[data-unit-price-delta]').textContent ?? '').toMatch(/[+-]USD \d+\.\d{4}\b/)
        expect(mustQuery(deltaPanel, '[data-monthly-cost-delta]').textContent ?? '').toMatch(/[+-]USD \d+\.\d{2}\b/)
        mustQuery<HTMLButtonElement>(card, 'button[type="submit"][data-route-card-action="save"]')
        mustQuery<HTMLButtonElement>(card, 'button[data-route-card-action="cancel"]')
      } else if (state === 'OK') {
        const receiptPanel = mustQuery<HTMLElement>(card, '[data-testid="saved-receipt-panel"]')
        expect(receiptPanel.getAttribute('role')).toBe('status')
        const diff = mustQuery<HTMLElement>(receiptPanel, '[data-testid="saved-model-diff"]')
        const prevText = mustQuery(diff, '[data-previous-model]').textContent?.trim() ?? ''
        const nextText = mustQuery(diff, '[data-confirmed-model]').textContent?.trim() ?? ''
        expect(prevText).not.toBe('')
        expect(nextText).not.toBe('')
        expect(nextText).not.toBe(prevText)
        expect(mustQuery(receiptPanel, '[data-receipt-ref]').textContent?.trim()).not.toBe('')
        expect(mustQuery(receiptPanel, '[data-confirmed-at]').textContent?.trim()).not.toBe('')
        expect(card.querySelector('[data-route-card-action="save"]')).toBeNull()
      } else if (state === 'BUDGET') {
        const budgetPanel = mustQuery<HTMLElement>(card, '[data-testid="budget-exceeded-panel"]')
        expect(mustQuery(budgetPanel, '[data-budget-shortfall]').textContent ?? '').toMatch(/\bUSD \d+\.\d{2}\b/)
        const walletLink = mustQuery<HTMLAnchorElement>(budgetPanel, 'a[data-testid="budget-wallet-link"]')
        expect(walletLink.getAttribute('href')).toBe('/wallet')
        expect(card.querySelector('[data-route-card-action="save"]')).toBeNull()
        expect(card.querySelector('button[type="submit"]')).toBeNull()
      } else if (state === 'BLOCK') {
        expect(task).not.toBe('site')
        const blockPanel = mustQuery<HTMLElement>(card, '[data-testid="block-reason-panel"]')
        expect(['CONSENT_REQUIRED', 'ELIGIBILITY_REQUIRED', 'EVAL_THRESHOLD_UNMET']).toContain(blockPanel.getAttribute('data-block-reason'))
        // 硬规则：BLOCK 态绝不渲染保存按钮
        expect(card.querySelector('[data-route-card-action="save"]')).toBeNull()
        expect(card.querySelector('button[type="submit"]')).toBeNull()
        for (const btn of card.querySelectorAll('button')) {
          expect(btn.textContent ?? '').not.toMatch(/保存|Save/i)
        }
      }

      // 英文态同步校验零中文残留
      await mount('en', h(TaskRouteCard, { locale: 'en', task, state }))
      expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    })

    it('TaskRouteCard 对非法组合 site × BLOCK 立即抛出 RangeError', async () => {
      const { TaskRouteCard } = await loadRoutingModule<TaskRouteCardModule>('task-route-card.tsx')
      await expect(mount('zh-CN', h(TaskRouteCard, { locale: 'zh-CN', task: 'site', state: 'BLOCK' }))).rejects.toThrow(RangeError)
    })
  })

  it('4. page.tsx 接入 requireSession()、LocalDemoNotice 守卫与返回 /settings/model 链接，绝不泄露 UUID；loading/error 边界合规', async () => {
    const tenantUuid = '22222222-3333-4444-8555-666666666666'
    const userUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

    // (a) 正常开通会话渲染工作台，零 UUID 泄露，含返回 /settings/model 入口
    requireSessionMock.mockResolvedValueOnce({ tenantId: tenantUuid, userId: userUuid })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)

    const pageMod = await loadRoutingModule<SettingsModelRoutingPageModule>('page.tsx')
    const element = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(isUnprovisionedLocalDemoSessionMock).toHaveBeenCalledWith({ tenantId: tenantUuid, userId: userUuid })
    expect(element.props.current).toBe('/settings/model/routing')

    await mount('zh-CN', element.props.children)
    expect(host.innerHTML).not.toContain(tenantUuid)
    expect(host.innerHTML).not.toContain(userUuid)
    expect(host.innerHTML).not.toMatch(UUID_V4_LIKE_RE)
    expect(host.querySelector('a[href="/settings/model"]')).not.toBeNull()
    expect(host.querySelectorAll('article[data-task-key]').length).toBe(7)

    // (b) 未开通本地演示租户会话渲染温和 LocalDemoNotice（无 role="alert"）
    requireSessionMock.mockResolvedValueOnce({ tenantId: tenantUuid, userId: userUuid })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoElement = await pageMod.default()
    await mount('en', demoElement.props.children)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // (c) loading.tsx 与 error.tsx 路由边界
    const loadingMod = await loadRoutingModule<{ default: ComponentType }>('loading.tsx')
    await mount('en', h(loadingMod.default))
    const loadingEl = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingEl.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const errorMod = await loadRoutingModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const secretErr = Object.assign(new Error('postgres://admin:secret@db.internal:5432/prod SELECT api_key FROM model_keys'), {
      digest: 'ROUTING_TASK_503',
      stack: 'Error: secret\n    at /srv/internal/model-routing.ts:31:7',
    })
    await mount('zh-CN', h(errorMod.default, { error: secretErr, reset }))
    mustQuery(host, '[data-route-state="error"]')
    mustQuery(host, '[role="alert"]')
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('api_key')
    expect(host.textContent ?? '').not.toContain('/srv/internal')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('5. 交互工作台与 PUT /api/model-routing/tasks/[task] 闭环：状态切换（R→EDIT/BUDGET/BLOCK）与 503/网络错误不伪造 OK、200 权威回执进入 OK', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const { TaskRoutingMatrixWorkbench } = await loadRoutingModule<TaskRoutingMatrixWorkbenchModule>('task-routing-matrix-workbench.tsx')
    await mount('zh-CN', h(TaskRoutingMatrixWorkbench, { locale: 'zh-CN' }))

    // 首屏温和 role="note" 提示，零虚假 role="alert"，7 张任务卡初始处于 R 态
    const banner = mustQuery<HTMLElement>(host, '[data-testid="routing-gateway-note"]')
    expect(banner.getAttribute('role')).toBe('note')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelectorAll('article[data-card-state="R"]').length).toBe(7)

    // 进入 reply 任务的编辑态（R -> EDIT）
    const replyCardR = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="R"]')
    const enterEditBtn = mustQuery<HTMLButtonElement>(replyCardR, 'button[data-route-card-action="enter-edit"]')
    await act(async () => enterEditBtn.click())

    const replyCardEdit = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="EDIT"]')
    const selectEl = mustQuery<HTMLSelectElement>(replyCardEdit, 'select[data-testid="candidate-model-select-reply"]')

    // (a) 切换至超预算合规模型 -> 进入 BUDGET 态并出现 /wallet 链接且隐藏保存按钮
    await act(async () => {
      selectEl.value = 'mistral-premier-eu'
      selectEl.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const replyCardBudget = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="BUDGET"]')
    expect(mustQuery(replyCardBudget, 'a[data-testid="budget-wallet-link"]').getAttribute('href')).toBe('/wallet')
    expect(replyCardBudget.querySelector('[data-route-card-action="save"]')).toBeNull()

    // (b) 切换至未签署同意书的境内端点 -> 进入 BLOCK 态且绝不渲染保存按钮
    const selectInBudget = mustQuery<HTMLSelectElement>(replyCardBudget, 'select[data-testid="candidate-model-select-reply"]')
    await act(async () => {
      selectInBudget.value = 'deepseek-v3-cn'
      selectInBudget.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const replyCardBlock = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="BLOCK"]')
    expect(replyCardBlock.querySelector('[data-route-card-action="save"]')).toBeNull()
    expect(replyCardBlock.querySelector('button[type="submit"]')).toBeNull()

    // (c) 切回合规且预算内的候选模型 mistral-large-eu -> 回到 EDIT 态并显示估价差额
    const selectInBlock = mustQuery<HTMLSelectElement>(replyCardBlock, 'select[data-testid="candidate-model-select-reply"]')
    await act(async () => {
      selectInBlock.value = 'mistral-large-eu'
      selectInBlock.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const replyCardReadyToSave = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="EDIT"]')
    expect(mustQuery(replyCardReadyToSave, '[data-unit-price-delta]').textContent ?? '').toContain('-USD 0.0005')

    // (d) 服务端返回 503（如实时网关凭据或写入接口未就绪）-> 绝不伪造 OK，保留草稿 mistral-large-eu 并弹出 role="alert"
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'service_unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const saveBtn1 = mustQuery<HTMLButtonElement>(replyCardReadyToSave, 'button[data-route-card-action="save"]')
    await act(async () => saveBtn1.click())

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/model-routing/tasks/reply')
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit)?.method).toBe('PUT')

    const stillEditAfter503 = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="EDIT"]')
    expect(host.querySelector('article[data-task-key="reply"][data-card-state="OK"]')).toBeNull()
    expect(mustQuery<HTMLSelectElement>(stillEditAfter503, 'select[data-testid="candidate-model-select-reply"]').value).toBe('mistral-large-eu')
    const alert503 = mustQuery<HTMLElement>(stillEditAfter503, '[data-testid="unconfirmed-save-alert"]')
    expect(alert503.getAttribute('role')).toBe('alert')

    // (e) 网络异常或残缺 200 JSON 同样绝不伪造 OK
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await act(async () => mustQuery<HTMLButtonElement>(stillEditAfter503, 'button[data-route-card-action="save"]').click())
    expect(host.querySelector('article[data-task-key="reply"][data-card-state="OK"]')).toBeNull()
    mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="EDIT"] [role="alert"]')

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    await act(async () =>
      mustQuery<HTMLButtonElement>(host, 'article[data-task-key="reply"][data-card-state="EDIT"] button[data-route-card-action="save"]').click(),
    )
    expect(host.querySelector('article[data-task-key="reply"][data-card-state="OK"]')).toBeNull()

    // (f) 服务端返回权威 200 确认回执 -> 进入 OK 态，展示新旧模型对比 + 权威回执号与确认时间（且任何潜在 UUID 被安全脱敏）
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          task: 'reply',
          confirmedEndpointKey: 'mistral-large-eu',
          receiptRef: 'RCPT-20261216-8841',
          confirmedAt: '2026-12-16 17:05 UTC+8',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    await act(async () =>
      mustQuery<HTMLButtonElement>(host, 'article[data-task-key="reply"][data-card-state="EDIT"] button[data-route-card-action="save"]').click(),
    )

    const replyCardOk = mustQuery<HTMLElement>(host, 'article[data-task-key="reply"][data-card-state="OK"]')
    expect(replyCardOk.querySelector('[role="alert"]')).toBeNull()
    const diff = mustQuery<HTMLElement>(replyCardOk, '[data-testid="saved-model-diff"]')
    expect(mustQuery(diff, '[data-previous-model]').textContent ?? '').toContain('Qwen-Plus-Intl (SG)')
    expect(mustQuery(diff, '[data-confirmed-model]').textContent ?? '').toContain('Mistral-Large-Enterprise (EU)')
    expect(mustQuery(replyCardOk, '[data-receipt-ref]').textContent ?? '').toContain('RCPT-20261216-8841')
    expect(mustQuery(replyCardOk, '[data-confirmed-at]').textContent ?? '').toContain('2026-12-16 17:05 UTC+8')
    expect(host.innerHTML).not.toMatch(UUID_V4_LIKE_RE)
  })
})
