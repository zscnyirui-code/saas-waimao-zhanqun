// @vitest-environment happy-dom
// ADM-WALLET-BUDGET-OVERRUN-UI（J2-03 测试先行与一次性锁定）：
// 1. 独占路径 apps/admin/src/app/wallet/budget-overrun/** 完备性、纯同构模型零 'use client' 且统一复用 formatCnyAmount、
//    Tokens v2 零硬编码色值（零 hex / rgb() / hsl() / 100vw）、zh-CN 与 en 消息树 100% 递归对称及零内部编号泄露；
// 2. 月度总预算 + 四项分项预算（社媒营销、询盘处理、站点客服、经营周报）BigInt 分精确运算、保存中防重复提交、
//    保存成功同步服务端确认值并清理草稿、保存失败持久化至 sessionStorage 且刷新重挂载后草稿不被异步 GET 覆盖；
// 3. 1.5 倍超额停顿卡（GET /api/wallet/holds + POST /api/wallet/holds/:id/decision）：双按钮严格防重、
//    点击「批准续跑同一任务」弹出原生 <dialog>（showModal + aria-labelledby，零冗余 role/aria-modal）二次确认（取消 0 请求）、
//    approved 回执任务编号与原暂停任务编号严格逐字一致及 stopped 回执；
// 4. 任务开始前八态估价卡切换、formatCnyAmount 全量格式化与推荐改换经济模型降本启动；
// 5. 自动充值设置（支持 showAutoTopup 隐藏）：每月上限 < 单次充值金额硬性阻断与无障碍报错、本月已达上限提示、
//    启用/关闭开关切换及自动扣款通道暂未接入诚实降级说明；
// 6. RSC page.tsx / loading.tsx / error.tsx 边界、全交互控件 min-h-11（>=44px）与 1440 / 390 双视口零横向溢出结构守卫。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'
import { formatCnyAmount } from '@/components/desktop/ops-model'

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
const ROUTE_DIR = resolve(HERE, '../src/app/wallet/budget-overrun')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const FORBIDDEN_INTERNAL_CODES = [
  /\bUI-DX-\d+\b/i,
  /\bF06W\b/i,
  /\bDEMO-TR\b/i,
  /\bA5-10\b/i,
  /\bA5-13\b/i,
  /\bA5-07\b/i,
  /\bA3-15\b/i,
  /\bB-007\b/i,
  /\bOX01\b/i,
  /\bD42\b/i,
  /\bW14\b/i,
  /\bD17\b/i,
  /\bL09\b/i,
  /\bL12\b/i,
  /[（(]R3[）)]/,
  /·\s*R3\b/,
] as const

type BudgetCategoryKey = 'socialMarketing' | 'inquiryHandling' | 'siteSupport' | 'weeklyReport'

type TaskEstimateState =
  | 'calculating'
  | 'ready_to_freeze'
  | 'near_category_budget_warning'
  | 'exceeds_budget_blocked'
  | 'insufficient_balance_topup'
  | 'recommend_economy_model'
  | 'low_cost_direct_pass'
  | 'hold_locked_ready'

interface WalletBudgetDraftForm {
  readonly monthlyTotalYuan: string
  readonly socialMarketingYuan: string
  readonly inquiryHandlingYuan: string
  readonly siteSupportYuan: string
  readonly weeklyReportYuan: string
  readonly savedAt?: string
}

interface WalletBudgetOverrunModelModule {
  readonly BUDGET_CATEGORY_KEYS: readonly BudgetCategoryKey[]
  readonly TASK_ESTIMATE_STATES: readonly TaskEstimateState[]
  readonly parseYuanInputToCentsBigInt: (
    raw: string,
    options?: { readonly allowZero?: boolean },
  ) => { readonly ok: true; readonly cents: bigint } | { readonly ok: false; readonly code: string }
  readonly formatCentsViaCny: (cents: bigint | number) => string
  readonly formatCentsToPlainYuan: (cents: bigint | number) => string
  readonly sanitizeTaskBusinessRef: (rawRef: string, fallbackSeed?: string) => string
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: string) => string
  readonly computeOverrun150ThresholdCents: (originalEstimateCents: bigint | number) => bigint
  readonly isOverrunAtLeast150x: (actualSpentCents: bigint | number, originalEstimateCents: bigint | number) => boolean
  readonly getBudgetDraftStorageKey: (scopeKey?: string) => string
  readonly readBudgetDraftFromSession: (storage: Pick<Storage, 'getItem'> | null | undefined, scopeKey?: string) => WalletBudgetDraftForm | null
}

interface WalletBudgetOverrunWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly scopeKey?: string
  readonly showAutoTopup?: boolean
  readonly initialEstimateState?: TaskEstimateState
}

interface WalletBudgetOverrunWorkbenchModule {
  readonly WalletBudgetOverrunWorkbench: ComponentType<WalletBudgetOverrunWorkbenchProps>
}

interface WalletBudgetOverrunPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadRouteModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(ROUTE_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) {
    throw new Error(`Expected element matching selector: ${selector}`)
  }
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function collectKeyTree(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return prefix ? [prefix] : []
  }
  const keys: string[] = []
  for (const [k, v] of Object.entries(obj as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
    const next = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeyTree(v, next))
    } else {
      keys.push(next)
    }
  }
  return keys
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
    headers: { 'content-type': 'application/json' },
  })
}

describe('ADM-WALLET-BUDGET-OVERRUN-UI · 钱包总分项预算、1.5x 超额停顿续跑、任务前八态估价与自动充值工作台', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    sessionStorage.clear()
    localStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({
      tenantId: '11111111-2222-4333-8444-555555555599',
      userId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee88',
    })
    isUnprovisionedLocalDemoSessionMock.mockReset().mockResolvedValue(false)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    sessionStorage.clear()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('① 独占路径 9 个源码与语言文件齐全、同构模型零 use client 且调用 formatCnyAmount、零硬编码色值与 100vw', () => {
    const expectedFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-budget-overrun-model.ts',
      'wallet-overrun-authorize-dialog.tsx',
      'wallet-task-estimate-card.tsx',
      'wallet-budget-overrun-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const fileName of expectedFiles) {
      expect(existsSync(join(ROUTE_DIR, fileName)), `缺少 ${fileName}`).toBe(true)
    }

    const modelSrc = readFileSync(join(ROUTE_DIR, 'wallet-budget-overrun-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).toContain('formatCnyAmount')

    const codeFiles = readdirSync(ROUTE_DIR).filter((name) => /\.(ts|tsx)$/.test(name))
    for (const fileName of codeFiles) {
      const src = readFileSync(join(ROUTE_DIR, fileName), 'utf8')
      expect(src, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${fileName} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${fileName} 禁止任意字号类`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${fileName} 禁止使用 100vw 导致滚动条横向溢出`).not.toContain('100vw')
    }
  })

  it('② messages.zh-CN.json 与 messages.en.json 键结构 100% 递归对称、英文零中文残留且全目录零内部代号泄露', () => {
    const zhJson = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enJson = JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')) as unknown

    expect(collectKeyTree(zhJson)).toEqual(collectKeyTree(enJson))

    const zhFlat = flattenStrings(zhJson)
    const enFlat = flattenStrings(enJson)
    expect(Object.keys(zhFlat).length).toBeGreaterThan(35)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en 空文案: ${key}`).not.toBe('')
      expect(val, `en 不得残留中文字符: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const fileName of readdirSync(ROUTE_DIR)) {
      const content = readFileSync(join(ROUTE_DIR, fileName), 'utf8')
      for (const pattern of FORBIDDEN_INTERNAL_CODES) {
        expect(content, `${fileName} 不得包含内部代号 ${String(pattern)}`).not.toMatch(pattern)
      }
    }
  })

  it('③ BigInt 整数分精确换算、formatCnyAmount 金额格式化、1.5x 阈值与 36 位 UUID 业务单号脱敏纯函数核验', async () => {
    const model = await loadRouteModule<WalletBudgetOverrunModelModule>('wallet-budget-overrun-model.ts')

    expect(model.BUDGET_CATEGORY_KEYS).toEqual(['socialMarketing', 'inquiryHandling', 'siteSupport', 'weeklyReport'])
    expect(model.TASK_ESTIMATE_STATES).toHaveLength(8)

    // 避免 19.99 * 100 = 1998.9999999999998 浮点误差，全程 BigInt 精确为 1999n
    const parsed = model.parseYuanInputToCentsBigInt('19.99')
    expect(parsed).toEqual({ ok: true, cents: 1999n })
    expect(model.parseYuanInputToCentsBigInt('-1.00').ok).toBe(false)
    expect(model.parseYuanInputToCentsBigInt('12.345').ok).toBe(false)

    expect(model.formatCentsViaCny(528450n)).toBe(formatCnyAmount(5284.5))
    expect(model.formatCentsToPlainYuan(528450n)).toBe('5284.50')

    // 1.5 倍阈值计算：20000n -> 30000n
    expect(model.computeOverrun150ThresholdCents(20000n)).toBe(30000n)
    expect(model.isOverrunAtLeast150x(29999n, 20000n)).toBe(false)
    expect(model.isOverrunAtLeast150x(30000n, 20000n)).toBe(true)

    // 非 UUID 业务单号逐字保留，36 位 UUID 一律脱敏
    expect(model.sanitizeTaskBusinessRef('TSK-20261217-208')).toBe('TSK-20261217-208')
    const maskedFromUuid = model.sanitizeTaskBusinessRef('550e8400-e29b-41d4-a716-446655440000')
    expect(maskedFromUuid).not.toMatch(RAW_UUID_RE)
    expect(maskedFromUuid.startsWith('TSK-')).toBe(true)
  })

  it('④ 月度总预算 + 四项分项预算表单：保存中防重、保存成功展示服务端确认值（formatCnyAmount）并清理草稿', async () => {
    let resolvePut: ((res: Response) => void) | null = null
    const putCalls: unknown[] = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.endsWith('/api/wallet/budgets') && method === 'GET') {
        return jsonResponse({
          monthlyTotalCents: 500000,
          categories: {
            socialMarketingCents: 150000,
            inquiryHandlingCents: 120000,
            siteSupportCents: 100000,
            weeklyReportCents: 80000,
          },
          updatedAt: '2026-12-17 09:00 UTC',
        })
      }
      if (url.endsWith('/api/wallet/budgets') && method === 'PUT') {
        putCalls.push(JSON.parse(String(init?.body ?? '{}')))
        return await new Promise<Response>((resolve) => {
          resolvePut = resolve
        })
      }
      if (url.endsWith('/api/wallet/holds')) {
        return jsonResponse({ items: [] })
      }
      if (url.endsWith('/api/wallet/auto-topup')) {
        return jsonResponse({
          enabled: true,
          triggerThresholdCents: 20000,
          singleTopupCents: 50000,
          monthlyCapCents: 200000,
          monthlyUsedCents: 50000,
        })
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    const model = await loadRouteModule<WalletBudgetOverrunModelModule>('wallet-budget-overrun-model.ts')

    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', scopeKey: 'SCP-TEST01' })))
    })
    await flushUi()

    expect(mustQuery(host, '[data-budget-confirmed="monthlyTotal"]').textContent).toContain(formatCnyAmount(5000))
    expect(mustQuery(host, '[data-budget-confirmed="socialMarketing"]').textContent).toContain(formatCnyAmount(1500))
    expect(mustQuery(host, '[data-budget-confirmed="inquiryHandling"]').textContent).toContain(formatCnyAmount(1200))
    expect(mustQuery(host, '[data-budget-confirmed="siteSupport"]').textContent).toContain(formatCnyAmount(1000))
    expect(mustQuery(host, '[data-budget-confirmed="weeklyReport"]').textContent).toContain(formatCnyAmount(800))

    // 修改月总预算与四项分项预算
    await act(async () => {
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="monthlyTotalYuan"]'), '6800.00')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="socialMarketingYuan"]'), '2200.50')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="inquiryHandlingYuan"]'), '1600.25')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="siteSupportYuan"]'), '1300.00')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="weeklyReportYuan"]'), '900.25')
    })
    await flushUi()

    // 四项分项合计 = 2200.50 + 1600.25 + 1300.00 + 900.25 = 6001.00
    expect(mustQuery(host, '[data-budget-metric="allocatedTotal"]').textContent).toContain(formatCnyAmount(6001))

    const saveBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-budgets"]')
    await act(async () => {
      saveBtn.click()
      saveBtn.click()
      saveBtn.click()
    })

    // 保存中严格防重复提交：连点 3 次仅发出 1 次 PUT，按钮处于 disabled
    expect(putCalls).toHaveLength(1)
    expect(saveBtn.disabled).toBe(true)
    expect(putCalls[0]).toEqual({
      monthlyTotalCents: 680000,
      categories: {
        socialMarketingCents: 220050,
        inquiryHandlingCents: 160025,
        siteSupportCents: 130000,
        weeklyReportCents: 90025,
      },
    })

    // 服务端确认保存成功
    await act(async () => {
      resolvePut?.(
        jsonResponse({
          monthlyTotalCents: 680000,
          categories: {
            socialMarketingCents: 220050,
            inquiryHandlingCents: 160025,
            siteSupportCents: 130000,
            weeklyReportCents: 90025,
          },
          updatedAt: '2026-12-17 10:15 UTC',
        }),
      )
    })
    await flushUi()

    expect(mustQuery(host, '[data-budget-save-status="saved"]')).toBeTruthy()
    expect(mustQuery(host, '[data-budget-confirmed="monthlyTotal"]').textContent).toContain(formatCnyAmount(6800))
    expect(mustQuery(host, '[data-budget-confirmed="socialMarketing"]').textContent).toContain(formatCnyAmount(2200.5))
    expect(model.readBudgetDraftFromSession(sessionStorage, 'SCP-TEST01')).toBeNull()
  })

  it('⑤ 预算保存失败将未提交草稿持久化至 sessionStorage，刷新/重新挂载后草稿完整恢复且可一键重试成功', async () => {
    let shouldFailPut = true
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.endsWith('/api/wallet/budgets') && method === 'GET') {
        return jsonResponse({
          monthlyTotalCents: 400000,
          categories: {
            socialMarketingCents: 100000,
            inquiryHandlingCents: 100000,
            siteSupportCents: 100000,
            weeklyReportCents: 50000,
          },
        })
      }
      if (url.endsWith('/api/wallet/budgets') && method === 'PUT') {
        if (shouldFailPut) {
          return jsonResponse({ error: 'upstream_timeout' }, 503)
        }
        const body = JSON.parse(String(init?.body ?? '{}'))
        return jsonResponse(body, 200)
      }
      if (url.endsWith('/api/wallet/holds')) return jsonResponse({ items: [] })
      if (url.endsWith('/api/wallet/auto-topup')) {
        return jsonResponse({
          enabled: false,
          triggerThresholdCents: 15000,
          singleTopupCents: 30000,
          monthlyCapCents: 120000,
          monthlyUsedCents: 0,
        })
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    const model = await loadRouteModule<WalletBudgetOverrunModelModule>('wallet-budget-overrun-model.ts')

    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', scopeKey: 'SCP-DRAFT99' })))
    })
    await flushUi()

    await act(async () => {
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="monthlyTotalYuan"]'), '7500.80')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="socialMarketingYuan"]'), '2500.40')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="inquiryHandlingYuan"]'), '1800.40')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="siteSupportYuan"]'), '1500.00')
      setInputValue(mustQuery<HTMLInputElement>(host, 'input[name="weeklyReportYuan"]'), '700.00')
    })

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="save-budgets"]').click()
    })
    await flushUi()

    // 保存失败：出现 alert 与重试按钮，服务端确认值仍保持旧值 ¥ 4,000.00，且草稿已写入 sessionStorage
    const failedAlert = mustQuery(host, '[data-budget-save-status="failed"]')
    expect(failedAlert.getAttribute('role')).toBe('alert')
    expect(mustQuery(host, 'button[data-action="retry-save-budgets"]')).toBeTruthy()
    expect(mustQuery(host, '[data-budget-confirmed="monthlyTotal"]').textContent).toContain(formatCnyAmount(4000))

    const savedDraft = model.readBudgetDraftFromSession(sessionStorage, 'SCP-DRAFT99')
    expect(savedDraft).toMatchObject({
      monthlyTotalYuan: '7500.80',
      socialMarketingYuan: '2500.40',
      inquiryHandlingYuan: '1800.40',
      siteSupportYuan: '1500.00',
      weeklyReportYuan: '700.00',
    })

    // 模拟浏览器刷新页面：完全卸载旧根节点并新建根节点重新挂载（异步 GET 返回旧值 4000.00 不得冲掉草稿！）
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', scopeKey: 'SCP-DRAFT99' })))
    })
    await flushUi()

    expect(mustQuery(host, '[data-budget-draft-restored="true"]')).toBeTruthy()
    expect(mustQuery<HTMLInputElement>(host, 'input[name="monthlyTotalYuan"]').value).toBe('7500.80')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="socialMarketingYuan"]').value).toBe('2500.40')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="inquiryHandlingYuan"]').value).toBe('1800.40')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="siteSupportYuan"]').value).toBe('1500.00')
    expect(mustQuery<HTMLInputElement>(host, 'input[name="weeklyReportYuan"]').value).toBe('700.00')
    expect(mustQuery(host, '[data-budget-confirmed="monthlyTotal"]').textContent).toContain(formatCnyAmount(4000))

    // 点击重试按钮成功后清理 sessionStorage 草稿并更新确认值
    shouldFailPut = false
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="retry-save-budgets"]').click()
    })
    await flushUi()

    expect(mustQuery(host, '[data-budget-save-status="saved"]')).toBeTruthy()
    expect(mustQuery(host, '[data-budget-confirmed="monthlyTotal"]').textContent).toContain(formatCnyAmount(7500.8))
    expect(model.readBudgetDraftFromSession(sessionStorage, 'SCP-DRAFT99')).toBeNull()
  })

  it('⑥ 1.5 倍超额停顿卡：清晰展示暂停任务要素与脱敏单号，原生 <dialog> 二次确认取消时 0 决断请求', async () => {
    const decisionCalls: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/api/wallet/budgets')) {
        return jsonResponse({
          monthlyTotalCents: 500000,
          categories: { socialMarketingCents: 150000, inquiryHandlingCents: 120000, siteSupportCents: 100000, weeklyReportCents: 80000 },
        })
      }
      if (url.endsWith('/api/wallet/holds') && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'hold-overrun-01',
              taskName: '欧美五语产品目录深度译校与社媒摘要',
              taskRef: 'TSK-20261217-501',
              categoryKey: 'socialMarketing',
              originalEstimateCents: 12000,
              actualSpentCents: 19200,
              requestedNewCapCents: 26000,
            },
            {
              id: 'hold-uuid-02',
              taskName: '历史询盘意图标注任务',
              taskRef: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
              categoryKey: 'inquiryHandling',
              originalEstimateCents: 8000,
              actualSpentCents: 12800,
              requestedNewCapCents: 18000,
            },
          ],
        })
      }
      if (url.includes('/api/wallet/holds/') && url.endsWith('/decision')) {
        decisionCalls.push(url)
        return jsonResponse({ decision: 'approved' })
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', showAutoTopup: false })))
    })
    await flushUi()

    // 全页零 36 位 UUID 泄露
    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)

    const card1 = mustQuery<HTMLElement>(host, '[data-hold-card="hold-overrun-01"]')
    expect(mustQuery(card1, '[data-hold-field="task-name"]').textContent).toContain('欧美五语产品目录深度译校与社媒摘要')
    expect(mustQuery(card1, '[data-hold-field="task-ref"]').textContent?.trim()).toBe('TSK-20261217-501')
    expect(mustQuery(card1, '[data-hold-field="original-estimate"]').textContent).toContain(formatCnyAmount(120))
    expect(mustQuery(card1, '[data-hold-field="actual-spent"]').textContent).toContain(formatCnyAmount(192))
    expect(mustQuery(card1, '[data-hold-field="requested-new-cap"]').textContent).toContain(formatCnyAmount(260))

    // 点击「批准续跑同一任务」：弹出原生 <dialog>，无冗余 role="dialog" / aria-modal，此时 0 决断请求
    await act(async () => {
      mustQuery<HTMLButtonElement>(card1, 'button[data-action="open-approve-hold"]').click()
    })
    await flushUi()

    expect(decisionCalls).toHaveLength(0)
    const dialogEl = mustQuery<HTMLDialogElement>(document, 'dialog#wallet-overrun-authorize-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    expect(dialogEl.getAttribute('aria-labelledby')).toBeTruthy()
    expect(mustQuery(dialogEl, '[data-dialog-field="task-ref"]').textContent?.trim()).toBe('TSK-20261217-501')

    // 点击取消：关闭弹窗，发出 0 次 POST 请求
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="cancel-overrun-authorize"]').click()
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    expect(decisionCalls).toHaveLength(0)
  })

  it('⑦ 1.5 倍超额停顿卡批准续跑：双按钮防重复提交，且 approved 回执任务编号与原暂停任务编号严格逐字一致', async () => {
    let resolveDecision: ((res: Response) => void) | null = null
    const decisionPayloads: Array<{ url: string; body: unknown }> = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/api/wallet/budgets')) {
        return jsonResponse({
          monthlyTotalCents: 500000,
          categories: { socialMarketingCents: 150000, inquiryHandlingCents: 120000, siteSupportCents: 100000, weeklyReportCents: 80000 },
        })
      }
      if (url.endsWith('/api/wallet/holds') && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'hold-same-task-77',
              taskName: '德国工业阀门展前 60 封询盘批量草拟',
              taskRef: 'TSK-20261217-770',
              categoryKey: 'inquiryHandling',
              originalEstimateCents: 10000,
              actualSpentCents: 16500,
              requestedNewCapCents: 24000,
            },
          ],
        })
      }
      if (url.endsWith('/api/wallet/holds/hold-same-task-77/decision') && method === 'POST') {
        decisionPayloads.push({ url, body: JSON.parse(String(init?.body ?? '{}')) })
        return await new Promise<Response>((resolve) => {
          resolveDecision = resolve
        })
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', showAutoTopup: false })))
    })
    await flushUi()

    const card = mustQuery<HTMLElement>(host, '[data-hold-card="hold-same-task-77"]')
    const originalTaskRef = mustQuery(card, '[data-hold-field="task-ref"]').textContent?.trim()
    expect(originalTaskRef).toBe('TSK-20261217-770')

    const approveBtn = mustQuery<HTMLButtonElement>(card, 'button[data-action="open-approve-hold"]')
    const stopBtn = mustQuery<HTMLButtonElement>(card, 'button[data-action="stop-hold"]')

    await act(async () => {
      approveBtn.click()
    })
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(document, 'dialog#wallet-overrun-authorize-dialog')
    const confirmBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-overrun-authorize"]')

    // 快速连点确认按钮 + 尝试点击停止按钮：严格只发出 1 次 POST 请求，且卡片双按钮立即禁用
    await act(async () => {
      confirmBtn.click()
      confirmBtn.click()
      stopBtn.click()
    })

    expect(decisionPayloads).toHaveLength(1)
    expect(decisionPayloads[0]?.body).toMatchObject({
      decision: 'approve',
      taskRef: 'TSK-20261217-770',
      requestedNewCapCents: 24000,
    })
    expect(approveBtn.disabled).toBe(true)
    expect(stopBtn.disabled).toBe(true)

    await act(async () => {
      resolveDecision?.(
        jsonResponse({
          decision: 'approved',
          taskRef: 'TSK-20261217-770',
          effectiveCapCents: 24000,
          receiptRef: 'RCP-HOLD-770',
        }),
      )
    })
    await flushUi()

    // 决断后双按钮持续禁用，且 approved 正式回执中的任务编号与原暂停任务编号严格逐字一致
    expect(approveBtn.disabled).toBe(true)
    expect(stopBtn.disabled).toBe(true)
    const receipt = mustQuery<HTMLElement>(card, '[data-hold-receipt="approved"]')
    expect(mustQuery(receipt, '[data-receipt-field="task-ref"]').textContent?.trim()).toBe(originalTaskRef)
    expect(mustQuery(receipt, '[data-receipt-field="effective-cap"]').textContent).toContain(formatCnyAmount(240))
  })

  it('⑧ 1.5 倍超额停顿卡停止剩余处理：快速连点仅发出 1 次 stop 请求并生成 stopped 正式回执', async () => {
    let resolveStop: ((res: Response) => void) | null = null
    const stopCalls: unknown[] = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/api/wallet/budgets')) {
        return jsonResponse({
          monthlyTotalCents: 500000,
          categories: { socialMarketingCents: 150000, inquiryHandlingCents: 120000, siteSupportCents: 100000, weeklyReportCents: 80000 },
        })
      }
      if (url.endsWith('/api/wallet/holds') && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'hold-stop-88',
              taskName: '多站点客服知识库全量重索引',
              taskRef: 'TSK-20261217-880',
              categoryKey: 'siteSupport',
              originalEstimateCents: 14000,
              actualSpentCents: 22400,
              requestedNewCapCents: 32000,
            },
          ],
        })
      }
      if (url.endsWith('/api/wallet/holds/hold-stop-88/decision') && method === 'POST') {
        stopCalls.push(JSON.parse(String(init?.body ?? '{}')))
        return await new Promise<Response>((resolve) => {
          resolveStop = resolve
        })
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', showAutoTopup: false })))
    })
    await flushUi()

    const card = mustQuery<HTMLElement>(host, '[data-hold-card="hold-stop-88"]')
    const approveBtn = mustQuery<HTMLButtonElement>(card, 'button[data-action="open-approve-hold"]')
    const stopBtn = mustQuery<HTMLButtonElement>(card, 'button[data-action="stop-hold"]')

    await act(async () => {
      stopBtn.click()
      stopBtn.click()
      approveBtn.click()
    })

    expect(stopCalls).toHaveLength(1)
    expect(stopCalls[0]).toMatchObject({ decision: 'stop', taskRef: 'TSK-20261217-880' })
    expect(approveBtn.disabled).toBe(true)
    expect(stopBtn.disabled).toBe(true)

    await act(async () => {
      resolveStop?.(
        jsonResponse({
          decision: 'stopped',
          taskRef: 'TSK-20261217-880',
          receiptRef: 'RCP-STOP-880',
        }),
      )
    })
    await flushUi()

    const receipt = mustQuery<HTMLElement>(card, '[data-hold-receipt="stopped"]')
    expect(mustQuery(receipt, '[data-receipt-field="task-ref"]').textContent?.trim()).toBe('TSK-20261217-880')
    expect(mustQuery(receipt, '[data-receipt-field="settled-amount"]').textContent).toContain(formatCnyAmount(224))
    expect(approveBtn.disabled).toBe(true)
    expect(stopBtn.disabled).toBe(true)
  })

  it('⑨ 任务开始前八态估价卡：完整覆盖 8 种估价与冻结状态切换，并支持一键改换经济模型降本启动', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ items: [] })),
    )

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', showAutoTopup: false, initialEstimateState: 'calculating' })))
    })
    await flushUi()

    const allStates: readonly TaskEstimateState[] = [
      'calculating',
      'ready_to_freeze',
      'near_category_budget_warning',
      'exceeds_budget_blocked',
      'insufficient_balance_topup',
      'recommend_economy_model',
      'low_cost_direct_pass',
      'hold_locked_ready',
    ]

    for (const state of allStates) {
      const tab = mustQuery<HTMLButtonElement>(host, `button[data-estimate-state-tab="${state}"]`)
      await act(async () => {
        tab.click()
      })
      await flushUi()

      const card = mustQuery<HTMLElement>(host, '[data-section="task-estimate-card"]')
      expect(card.getAttribute('data-estimate-state')).toBe(state)
      const launchBtn = mustQuery<HTMLButtonElement>(card, 'button[data-action="launch-estimated-task"]')

      if (state === 'calculating' || state === 'exceeds_budget_blocked' || state === 'insufficient_balance_topup') {
        expect(launchBtn.disabled, `${state} 状态下启动按钮应禁用`).toBe(true)
      }
      if (state === 'insufficient_balance_topup') {
        expect(mustQuery(card, '[data-estimate-metric="shortfall"]').textContent).toContain('¥ ')
        expect(card.querySelector('a[href="/wallet/topup"]')).toBeTruthy()
      }
      if (state === 'low_cost_direct_pass') {
        expect(mustQuery(card, '[data-estimate-metric="freeze-hold"]').textContent).toContain(formatCnyAmount(0))
        expect(launchBtn.disabled).toBe(false)
      }
      if (state === 'hold_locked_ready') {
        expect(launchBtn.disabled).toBe(false)
      }
    }

    // 切到「推荐改换经济模型降本启动」并点击「改换经济模型」
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-estimate-state-tab="recommend_economy_model"]').click()
    })
    await flushUi()

    const estimateCard = mustQuery<HTMLElement>(host, '[data-section="task-estimate-card"]')
    expect(estimateCard.getAttribute('data-active-model')).toBe('standard')
    const stdText = mustQuery(estimateCard, '[data-estimate-metric="estimated"]').textContent ?? ''
    const ecoText = mustQuery(estimateCard, '[data-estimate-metric="economy-estimated"]').textContent ?? ''
    expect(stdText).toContain('¥ ')
    expect(ecoText).toContain('¥ ')
    expect(stdText).not.toBe(ecoText)
    expect(mustQuery(estimateCard, '[data-estimate-metric="economy-savings"]').textContent).toContain('¥ ')

    await act(async () => {
      mustQuery<HTMLButtonElement>(estimateCard, 'button[data-action="switch-economy-model"]').click()
    })
    await flushUi()

    expect(estimateCard.getAttribute('data-active-model')).toBe('economy')
    expect(mustQuery(estimateCard, '[data-estimate-metric="estimated"]').textContent).toBe(ecoText)
    expect(mustQuery<HTMLButtonElement>(estimateCard, 'button[data-action="launch-estimated-task"]').disabled).toBe(false)
  })

  it('⑩ 自动充值硬性校验：每月自动充值上限 < 单次充值金额时立即阻断提交并输出无障碍错误提示', async () => {
    const putAutoTopupCalls: unknown[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/api/wallet/budgets')) {
        return jsonResponse({
          monthlyTotalCents: 500000,
          categories: { socialMarketingCents: 150000, inquiryHandlingCents: 120000, siteSupportCents: 100000, weeklyReportCents: 80000 },
        })
      }
      if (url.endsWith('/api/wallet/holds')) return jsonResponse({ items: [] })
      if (url.endsWith('/api/wallet/auto-topup') && method === 'GET') {
        return jsonResponse({
          enabled: true,
          triggerThresholdCents: 20000,
          singleTopupCents: 50000,
          monthlyCapCents: 200000,
          monthlyUsedCents: 50000,
        })
      }
      if (url.endsWith('/api/wallet/auto-topup') && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}'))
        putAutoTopupCalls.push(body)
        return jsonResponse(body, 200)
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN' })))
    })
    await flushUi()

    const singleInput = mustQuery<HTMLInputElement>(host, 'input[name="singleTopupYuan"]')
    const monthlyCapInput = mustQuery<HTMLInputElement>(host, 'input[name="monthlyCapYuan"]')

    // 设置单次充值 800.00 元，每月自动充值上限 500.00 元（500 < 800）
    await act(async () => {
      setInputValue(singleInput, '800.00')
      setInputValue(monthlyCapInput, '500.00')
    })

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="save-auto-topup"]').click()
    })
    await flushUi()

    // 严格阻断：0 次 PUT 请求，monthlyCapYuan 标记 aria-invalid="true" 并通过 aria-describedby 关联 role="alert"
    expect(putAutoTopupCalls).toHaveLength(0)
    expect(monthlyCapInput.getAttribute('aria-invalid')).toBe('true')
    const errorEl = mustQuery<HTMLElement>(host, '[data-auto-topup-error="monthlyCapYuan"]')
    expect(errorEl.getAttribute('role')).toBe('alert')
    expect(monthlyCapInput.getAttribute('aria-describedby') ?? '').toContain(errorEl.id)

    // 修正每月上限为 2400.00 元（>= 800.00）后保存成功，并呈现未接扣款通道诚实降级说明
    await act(async () => {
      setInputValue(monthlyCapInput, '2400.00')
    })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="save-auto-topup"]').click()
    })
    await flushUi()

    expect(putAutoTopupCalls).toHaveLength(1)
    expect(putAutoTopupCalls[0]).toMatchObject({
      enabled: true,
      singleTopupCents: 80000,
      monthlyCapCents: 240000,
    })
    expect(monthlyCapInput.getAttribute('aria-invalid')).not.toBe('true')
    expect(mustQuery(host, '[data-auto-topup-save-status="saved"]').textContent).toContain('自动扣款通道暂未接入')
  })

  it('⑪ 自动充值已达上限提示、关闭开关切换、诚实降级横幅及 showAutoTopup=false 隐藏支持', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
      if (url.endsWith('/api/wallet/budgets')) {
        return jsonResponse({
          monthlyTotalCents: 500000,
          categories: { socialMarketingCents: 150000, inquiryHandlingCents: 120000, siteSupportCents: 100000, weeklyReportCents: 80000 },
        })
      }
      if (url.endsWith('/api/wallet/holds')) return jsonResponse({ items: [] })
      if (url.endsWith('/api/wallet/auto-topup')) {
        return jsonResponse({
          enabled: true,
          triggerThresholdCents: 20000,
          singleTopupCents: 50000,
          monthlyCapCents: 150000,
          monthlyUsedCents: 150000,
          monthlyCapReached: true,
        })
      }
      return jsonResponse({}, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', showAutoTopup: true })))
    })
    await flushUi()

    // 显著展示「本月自动充值已达上限」与「自动扣款通道暂未接入」诚实降级说明
    const capReachedEl = mustQuery(host, '[data-auto-topup-cap-reached="true"]')
    expect(capReachedEl.textContent).toContain('本月自动充值已达上限')
    expect(capReachedEl.textContent).toContain(formatCnyAmount(1500))

    const honestyEl = mustQuery(host, '[data-auto-topup-honesty="true"]')
    expect(honestyEl.textContent).toContain('自动扣款通道暂未接入')
    expect(honestyEl.textContent).toContain('不会发生自动扣款')

    // 切换关闭开关
    const switchBtn = mustQuery<HTMLButtonElement>(host, 'button[role="switch"][data-action="toggle-auto-topup"]')
    expect(switchBtn.getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      switchBtn.click()
    })
    expect(switchBtn.getAttribute('aria-checked')).toBe('false')

    // showAutoTopup=false 时整个自动充值区块隐藏
    await act(async () => {
      root.render(withIntl('zh-CN', h(WalletBudgetOverrunWorkbench, { locale: 'zh-CN', showAutoTopup: false })))
    })
    await flushUi()
    expect(host.querySelector('[data-section="auto-topup"]')).toBeNull()
  })

  it('⑫ RSC page.tsx / loading.tsx / error.tsx 边界、英文渲染零中文残留及全交互控件 min-h-11 触控高度核验', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
        if (url.endsWith('/api/wallet/budgets')) {
          return jsonResponse({
            monthlyTotalCents: 500000,
            categories: { socialMarketingCents: 150000, inquiryHandlingCents: 120000, siteSupportCents: 100000, weeklyReportCents: 80000 },
          })
        }
        if (url.endsWith('/api/wallet/holds')) {
          return jsonResponse({
            items: [
              {
                id: 'hold-en-01',
                taskName: 'Multilingual product sheet enrichment',
                taskRef: 'TSK-20261217-901',
                categoryKey: 'socialMarketing',
                originalEstimateCents: 10000,
                actualSpentCents: 16000,
                requestedNewCapCents: 22000,
              },
            ],
          })
        }
        if (url.endsWith('/api/wallet/auto-topup')) {
          return jsonResponse({
            enabled: true,
            triggerThresholdCents: 20000,
            singleTopupCents: 50000,
            monthlyCapCents: 200000,
            monthlyUsedCents: 50000,
          })
        }
        return jsonResponse({}, 404)
      }),
    )

    activeLocale = 'en'
    const pageMod = await loadRouteModule<WalletBudgetOverrunPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.props.current).toBe('/wallet/budget-overrun')

    const { WalletBudgetOverrunWorkbench } = await loadRouteModule<WalletBudgetOverrunWorkbenchModule>('wallet-budget-overrun-workbench.tsx')
    await act(async () => {
      root.render(withIntl('en', h(WalletBudgetOverrunWorkbench, { locale: 'en' })))
    })
    await flushUi()

    // 英文模式零中文残留
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 所有 button 与 input 均满足 min-h-11（>=44px）触控目标
    const controls = host.querySelectorAll<HTMLElement>('button, input')
    expect(controls.length).toBeGreaterThan(12)
    for (const el of controls) {
      expect(el.className, `控件缺少 min-h-11: ${el.tagName} ${el.getAttribute('name') ?? el.getAttribute('data-action') ?? ''}`).toContain('min-h-11')
    }

    // loading.tsx 与 error.tsx 契约核验
    const loadingMod = await loadRouteModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(mustQuery(host, '[data-route-state="loading"]').getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadRouteModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetFn = vi.fn()
    await act(async () => {
      root.render(withIntl('zh-CN', h(errorMod.default, { error: new Error('postgres://secret@db/wallet'), reset: resetFn })))
    })
    expect(mustQuery(host, '[data-route-state="error"]')).toBeTruthy()
    expect(host.textContent ?? '').not.toContain('postgres://')
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]').click()
    })
    expect(resetFn).toHaveBeenCalledTimes(1)
  })
})
