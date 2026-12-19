// @vitest-environment happy-dom
// ADM-MODEL-ROUTING-OVERVIEW-UI（UI-DX-06a + UI-DX-05 · P1 · B-005 只读可交付 · J2-03 测试先行与一次锁定）：
// 1. 独占路径文件完整性与卫生守卫：/settings/model 下 page.tsx、loading.tsx、error.tsx、model-routing-overview-model.ts、
//    model-routing-workbench.tsx、domestic-consent-gate-card.tsx、supplier-qualification-cards.tsx、messages.zh-CN.json、
//    messages.en.json 齐全；Tokens v2 语义类零硬编码 hex/rgb/hsl 与原始色板；双语键 100% 对称、英文零中文残留、零内部代号泄漏；
// 2. 服务端入口与路由边界：page.tsx 调用 requireSession()、挂载 AppShell(current="/settings/model") 且绝不向 DOM 泄露内部 UUID；
//    loading.tsx 渲染 aria-busy 骨架屏（motion-reduce:animate-none、零重复 <main>），error.tsx 渲染 role="alert"、min-h-11 重试且防堆栈泄露；
// 3. 七类任务只读总览（site / assistant / reply / chat / image / video / check）：显示模型层级、境内/跨境驻留徽标、严格 4 位小数带币种单价
//    （如 USD 0.0025）、兜底状态，以及无可用兜底端点（NOFALL）时的显式人工接管提示；
// 4. 境内处理同意书门禁（v1.3）：未签署、旧版 v1.2 待重签或已撤回时，境内路由选项全部禁用（disabled + aria-disabled="true"），
//    内联解释原因并诚实说明同意书法务定稿待接入及模型实时密钥未接入（role="note" 只读登记表模式）；
// 5. 版本化价目表切换、高质量/标准预设对比（含受限阻断原因）与供应商资格 A–D 四档说明卡；全交互控件 min-h-11（>=44px）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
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
const MODEL_DIR = resolve(HERE, '../src/app/settings/model')

type ModelTaskKey = 'site' | 'assistant' | 'reply' | 'chat' | 'image' | 'video' | 'check'
type PresetKey = 'standard' | 'high'
type PriceScheduleVersion = '2026-Q4.v2' | '2026-Q3.v1'
type QualificationTier = 'A' | 'B' | 'C' | 'D'
type ConsentGateState = 'UNSIGNED' | 'OUTDATED_VERSION' | 'REVOKED' | 'SIGNED_CURRENT'

interface DomesticConsentViewInput {
  readonly state: ConsentGateState
  readonly requiredVersion?: string
  readonly signedVersion?: string | null
  readonly signedAtDisplay?: string | null
  readonly revokedAtDisplay?: string | null
  readonly coveredProviders?: readonly string[]
  readonly isOwner?: boolean
  readonly legalTemplateReady?: boolean
}

interface TaskRouteOverviewRow {
  readonly taskKey: ModelTaskKey
  readonly primaryEndpointKey: string
  readonly primaryModelLabel: string
  readonly tierKey: string
  readonly residency: 'DOMESTIC' | 'CROSS_BORDER'
  readonly formattedUnitPrice: string
  readonly billingUnitKey: 'per1kTokens' | 'perImage' | 'perSecond'
  readonly fallbackStatus: 'ELIGIBLE_FALLBACK' | 'NOFALL'
  readonly fallbackModelLabel: string | null
  readonly pausesForManualReview: boolean
  readonly domesticCandidateKey: string
  readonly domesticCandidateBlocked: boolean
}

interface ModelRoutingOverviewSnapshot {
  readonly scheduleVersion: PriceScheduleVersion
  readonly scheduleEffectiveDate: string
  readonly preset: PresetKey
  readonly presetBlockedReasons: readonly ('ELIGIBILITY_REQUIRED' | 'CONSENT_REQUIRED')[]
  readonly domesticRoutingAllowed: boolean
  readonly tasks: readonly TaskRouteOverviewRow[]
}

interface ModelRoutingModelModule {
  readonly MODEL_TASK_KEYS: readonly ModelTaskKey[]
  readonly PRICE_SCHEDULE_VERSIONS: readonly PriceScheduleVersion[]
  readonly SUPPLIER_QUALIFICATION_TIERS: readonly QualificationTier[]
  readonly REQUIRED_CONSENT_VERSION: string
  readonly formatModelPrice4: (microsUsd: number, currency?: 'USD') => string
  readonly buildModelRoutingOverview: (input?: {
    readonly scheduleVersion?: PriceScheduleVersion
    readonly preset?: PresetKey
    readonly consent?: DomesticConsentViewInput
    readonly restrictedVendorEligible?: boolean
  }) => ModelRoutingOverviewSnapshot
}

interface ModelRoutingWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialConsent?: DomesticConsentViewInput
  readonly initialPreset?: PresetKey
  readonly initialScheduleVersion?: PriceScheduleVersion
  readonly restrictedVendorEligible?: boolean
  readonly liveGatewayConnected?: boolean
}

interface ModelRoutingWorkbenchModule {
  readonly ModelRoutingWorkbench: ComponentType<ModelRoutingWorkbenchProps>
}

interface SettingsModelPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadModelRouteModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(MODEL_DIR, fileName))) as T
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

describe('ADM-MODEL-ROUTING-OVERVIEW-UI · /settings/model 模型路由只读总览、价目表、同意书门禁与供应商资格', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    requireSessionMock.mockReset()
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

  it('1. 独占目录文件齐全、Tokens v2 零硬编码色值，且中英双语消息 100% 键对称、英文零中文、零内部代号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'model-routing-overview-model.ts',
      'model-routing-workbench.tsx',
      'domestic-consent-gate-card.tsx',
      'supplier-qualification-cards.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(MODEL_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const errorSrc = readFileSync(join(MODEL_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const codeFiles = readdirSync(MODEL_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(7)
    for (const file of codeFiles) {
      const code = stripComments(readFileSync(join(MODEL_DIR, file), 'utf8'))
      expect(code, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${file} 禁止 rgb/hsl 硬编码色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${file} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(code, `${file} 禁止非语义 Tailwind 色板`).not.toMatch(
        /\b(?:bg|text|border)-(?:slate|gray|zinc|red|amber|yellow|emerald|green|blue|indigo|violet)-\d{2,3}\b/,
      )
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(MODEL_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(MODEL_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en:${key} 不能为空`).not.toBe('')
      expect(val, `en:${key} 不得残留中文`).not.toMatch(/[\u4e00-\u9fff]/)
    }

    const forbiddenLeakRe = /\b(?:UI-DX-06a|UI-DX-06b|UI-DX-05|F08\.3|FRZ09|D42|B-005|B-010|H1-09|H1-22|NOFALL|R3)\b|模拟|原型演示/
    for (const [key, val] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(val, `${key} 禁止向可见文案泄露内部代号`).not.toMatch(forbiddenLeakRe)
    }
  })

  it('2. page.tsx 强制执行 requireSession() 且绝不向 DOM 泄露内部 UUID；loading.tsx 与 error.tsx 满足无障碍与防泄密边界', async () => {
    const tenantUuid = '11111111-2222-4333-8444-555555555555'
    const userUuid = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
    requireSessionMock.mockResolvedValueOnce({
      tenantId: tenantUuid,
      userId: userUuid,
      role: 'OWNER',
    })

    const pageMod = await loadModelRouteModule<SettingsModelPageModule>('page.tsx')
    const element = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(element.props.current).toBe('/settings/model')

    await mount('zh-CN', element.props.children)
    expect(host.innerHTML).not.toContain(tenantUuid)
    expect(host.innerHTML).not.toContain(userUuid)
    expect(host.innerHTML).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)

    const loadingMod = await loadModelRouteModule<{ default: ComponentType }>('loading.tsx')
    await mount('en', h(loadingMod.default))
    const loadingEl = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingEl.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const errorMod = await loadModelRouteModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')
    const reset = vi.fn()
    const secretErr = Object.assign(new Error('postgres://admin:supersecret@db.internal:5432/prod SELECT key_enc FROM gateway_key'), {
      digest: 'MODEL_ROUTE_503',
      stack: 'Error: secret\n    at /srv/internal/gateway.ts:19:4',
    })
    await mount('zh-CN', h(errorMod.default, { error: secretErr, reset }))
    mustQuery(host, '[data-route-state="error"]')
    mustQuery(host, '[role="alert"]')
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('key_enc')
    expect(host.textContent ?? '').not.toContain('/srv/internal')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('3. 纯领域模型对齐 7 类任务路由、严格 4 位小数带币种格式化、无兜底人工接管（NOFALL）与供应商 A–D 四档资格', async () => {
    const model = await loadModelRouteModule<ModelRoutingModelModule>('model-routing-overview-model.ts')

    expect(model.MODEL_TASK_KEYS).toEqual(['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'])
    expect(model.REQUIRED_CONSENT_VERSION).toBe('v1.3')
    expect(model.SUPPLIER_QUALIFICATION_TIERS).toEqual(['A', 'B', 'C', 'D'])
    expect(model.PRICE_SCHEDULE_VERSIONS).toEqual(['2026-Q4.v2', '2026-Q3.v1'])

    expect(model.formatModelPrice4(2_500)).toBe('USD 0.0025')
    expect(model.formatModelPrice4(10_000)).toBe('USD 0.0100')
    expect(model.formatModelPrice4(800)).toBe('USD 0.0008')
    expect(model.formatModelPrice4(40_000)).toBe('USD 0.0400')
    expect(model.formatModelPrice4(125_000)).toBe('USD 0.1250')

    const unsignedSnap = model.buildModelRoutingOverview({
      scheduleVersion: '2026-Q4.v2',
      preset: 'standard',
      consent: { state: 'UNSIGNED' },
      restrictedVendorEligible: false,
    })
    expect(unsignedSnap.domesticRoutingAllowed).toBe(false)
    expect(unsignedSnap.tasks.map((t) => t.taskKey)).toEqual(['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'])
    for (const row of unsignedSnap.tasks) {
      expect(row.formattedUnitPrice).toMatch(/^USD \d+\.\d{4}$/)
      expect(row.residency).toBe('CROSS_BORDER')
      expect(row.domesticCandidateBlocked).toBe(true)
    }

    const nofallTasks = unsignedSnap.tasks.filter((t) => t.fallbackStatus === 'NOFALL')
    expect(nofallTasks.length).toBeGreaterThanOrEqual(2)
    for (const row of nofallTasks) {
      expect(row.pausesForManualReview).toBe(true)
      expect(row.fallbackModelLabel).toBeNull()
    }

    const highBlockedSnap = model.buildModelRoutingOverview({
      scheduleVersion: '2026-Q4.v2',
      preset: 'high',
      consent: { state: 'UNSIGNED' },
      restrictedVendorEligible: false,
    })
    expect(highBlockedSnap.presetBlockedReasons).toContain('ELIGIBILITY_REQUIRED')
  })

  it('4. 7 类任务总览渲染模型层级、驻留徽标、4 位小数币种单价、NOFALL 人工暂停提示与诚实 role="note" 只读横幅', async () => {
    const { ModelRoutingWorkbench } = await loadModelRouteModule<ModelRoutingWorkbenchModule>('model-routing-workbench.tsx')
    await mount('zh-CN', h(ModelRoutingWorkbench, { locale: 'zh-CN' }))

    // 只读端点登记表提示采用温和 role="note"，首屏无虚假 role="alert" 红字报错
    const readonlyNote = mustQuery<HTMLElement>(host, '[data-testid="readonly-gateway-banner"]')
    expect(readonlyNote.getAttribute('role')).toBe('note')
    expect(host.querySelector('[role="alert"]')).toBeNull()

    // 全部 7 类任务均完整渲染：模型层级、境内/跨境驻留徽标、4 位小数带币种价格、兜底状态
    for (const taskKey of ['site', 'assistant', 'reply', 'chat', 'image', 'video', 'check'] as const) {
      const row = mustQuery<HTMLElement>(host, `[data-task-row="${taskKey}"]`)
      const tierEl = mustQuery<HTMLElement>(row, '[data-task-tier]')
      expect(tierEl.textContent?.trim()).not.toBe('')

      const residencyEl = mustQuery<HTMLElement>(row, '[data-residency]')
      expect(['DOMESTIC', 'CROSS_BORDER']).toContain(residencyEl.getAttribute('data-residency'))

      const priceEl = mustQuery<HTMLElement>(row, '[data-unit-price]')
      expect(priceEl.textContent ?? '').toMatch(/\bUSD \d+\.\d{4}\b/)

      const fallbackEl = mustQuery<HTMLElement>(row, '[data-fallback-status]')
      expect(['ELIGIBLE_FALLBACK', 'NOFALL']).toContain(fallbackEl.getAttribute('data-fallback-status'))
    }

    // NOFALL 任务显式渲染人工接管提示横幅与行内警告
    const nofallBanner = mustQuery<HTMLElement>(host, '[data-testid="nofall-human-handoff-banner"]')
    expect(nofallBanner.textContent ?? '').toContain('人工')
    const nofallRows = host.querySelectorAll('[data-fallback-status="NOFALL"]')
    expect(nofallRows.length).toBeGreaterThanOrEqual(2)
    const inlineHandoffs = host.querySelectorAll('[data-nofall-handoff="true"]')
    expect(inlineHandoffs.length).toBe(nofallRows.length)
  })

  it('5. 境内处理同意书门禁（v1.3）：未签署、v1.2 待重签与已撤回态均禁用境内选项并诚实说明法务文本待审定；签署有效后解除境内预览禁用', async () => {
    const { ModelRoutingWorkbench } = await loadModelRouteModule<ModelRoutingWorkbenchModule>('model-routing-workbench.tsx')

    // (a) 默认未签署 v1.3 + 法务正文待审定
    await mount(
      'zh-CN',
      h(ModelRoutingWorkbench, {
        locale: 'zh-CN',
        initialConsent: { state: 'UNSIGNED', requiredVersion: 'v1.3', legalTemplateReady: false },
      }),
    )
    const consentCard = mustQuery<HTMLElement>(host, '[data-testid="domestic-consent-gate"]')
    expect(consentCard.getAttribute('data-consent-state')).toBe('UNSIGNED')
    expect(consentCard.textContent ?? '').toContain('v1.3')

    const legalNotice = mustQuery<HTMLElement>(consentCard, '[data-testid="consent-legal-pending-notice"]')
    expect(legalNotice.textContent?.trim()).not.toBe('')

    const signBtn = mustQuery<HTMLButtonElement>(consentCard, 'button[data-consent-action="sign"]')
    expect(signBtn.disabled).toBe(true)
    expect(signBtn.getAttribute('aria-disabled')).toBe('true')

    const domesticOptions = host.querySelectorAll<HTMLButtonElement>('button[data-domestic-option]')
    expect(domesticOptions.length).toBe(7)
    for (const btn of domesticOptions) {
      expect(btn.disabled).toBe(true)
      expect(btn.getAttribute('aria-disabled')).toBe('true')
    }

    // (b) 版本升级（旧版 v1.2 -> 现行 v1.3）要求重签且境内选项继续禁用
    await mount(
      'zh-CN',
      h(ModelRoutingWorkbench, {
        locale: 'zh-CN',
        initialConsent: {
          state: 'OUTDATED_VERSION',
          signedVersion: 'v1.2',
          requiredVersion: 'v1.3',
          legalTemplateReady: false,
        },
      }),
    )
    const outdatedCard = mustQuery<HTMLElement>(host, '[data-testid="domestic-consent-gate"]')
    expect(outdatedCard.getAttribute('data-consent-state')).toBe('OUTDATED_VERSION')
    expect(outdatedCard.textContent ?? '').toContain('v1.2')
    expect(outdatedCard.textContent ?? '').toContain('v1.3')
    for (const btn of host.querySelectorAll<HTMLButtonElement>('button[data-domestic-option]')) {
      expect(btn.disabled).toBe(true)
      expect(btn.getAttribute('aria-disabled')).toBe('true')
    }

    // (c) 已撤回态（REVOKED）列出受影响任务且境内选项继续禁用
    await mount(
      'zh-CN',
      h(ModelRoutingWorkbench, {
        locale: 'zh-CN',
        initialConsent: {
          state: 'REVOKED',
          signedVersion: 'v1.3',
          requiredVersion: 'v1.3',
          revokedAtDisplay: '2026-12-10 14:30 UTC+8',
          legalTemplateReady: false,
        },
      }),
    )
    const revokedCard = mustQuery<HTMLElement>(host, '[data-testid="domestic-consent-gate"]')
    expect(revokedCard.getAttribute('data-consent-state')).toBe('REVOKED')
    expect(mustQuery(revokedCard, '[data-testid="consent-affected-tasks"]').textContent?.trim()).not.toBe('')
    for (const btn of host.querySelectorAll<HTMLButtonElement>('button[data-domestic-option]')) {
      expect(btn.disabled).toBe(true)
    }

    // (d) 已签署现行 v1.3 同意书时，境内候选预览按钮可切换且显示签署回执时间
    await mount(
      'zh-CN',
      h(ModelRoutingWorkbench, {
        locale: 'zh-CN',
        initialConsent: {
          state: 'SIGNED_CURRENT',
          signedVersion: 'v1.3',
          requiredVersion: 'v1.3',
          signedAtDisplay: '2026-12-14 09:15 UTC+8',
          coveredProviders: ['deepseek', 'dashscope'],
          legalTemplateReady: true,
        },
      }),
    )
    const signedCard = mustQuery<HTMLElement>(host, '[data-testid="domestic-consent-gate"]')
    expect(signedCard.getAttribute('data-consent-state')).toBe('SIGNED_CURRENT')
    expect(signedCard.textContent ?? '').toContain('2026-12-14 09:15 UTC+8')
    const enabledDomesticButtons = host.querySelectorAll<HTMLButtonElement>('button[data-domestic-option]')
    expect(enabledDomesticButtons.length).toBe(7)
    expect(enabledDomesticButtons[0]?.disabled).toBe(false)
  })

  it('6. 版本化价目表切换、高质量/标准预设对比、供应商资格 Class A–D 卡片、英文零中文残留与全控件 min-h-11', async () => {
    const { ModelRoutingWorkbench } = await loadModelRouteModule<ModelRoutingWorkbenchModule>('model-routing-workbench.tsx')

    await mount('en', h(ModelRoutingWorkbench, { locale: 'en' }))

    // 英文态全页面零中文残留
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 预设二选一预览（Standard vs High-Quality）及受限阻断原因展示
    const presetSection = mustQuery<HTMLElement>(host, '[data-testid="preset-comparison-section"]')
    mustQuery(presetSection, '[data-preset-card="standard"]')
    const highCard = mustQuery<HTMLElement>(presetSection, '[data-preset-card="high"]')
    expect(mustQuery(highCard, '[data-preset-blocked-reason]').textContent?.trim()).not.toBe('')

    const previewHighBtn = mustQuery<HTMLButtonElement>(presetSection, 'button[data-preset-preview="high"]')
    await act(async () => previewHighBtn.click())
    expect(previewHighBtn.getAttribute('aria-pressed')).toBe('true')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 版本化价目表切换（2026-Q4.v2 -> 2026-Q3.v1）且所有价格单元格严格 4 位小数带 USD 币种
    const priceSection = mustQuery<HTMLElement>(host, '[data-testid="price-schedule-section"]')
    expect(priceSection.getAttribute('data-schedule-version')).toBe('2026-Q4.v2')
    const initialPrices = Array.from(priceSection.querySelectorAll<HTMLElement>('[data-price-cell]')).map((el) => el.textContent?.trim() ?? '')
    expect(initialPrices.length).toBeGreaterThanOrEqual(6)
    for (const text of initialPrices) {
      expect(text).toMatch(/^USD \d+\.\d{4}\b/)
    }

    const q3SwitchBtn = mustQuery<HTMLButtonElement>(priceSection, 'button[data-schedule-switch="2026-Q3.v1"]')
    await act(async () => q3SwitchBtn.click())
    expect(priceSection.getAttribute('data-schedule-version')).toBe('2026-Q3.v1')
    const archivedPrices = Array.from(priceSection.querySelectorAll<HTMLElement>('[data-price-cell]')).map((el) => el.textContent?.trim() ?? '')
    expect(archivedPrices).not.toEqual(initialPrices)
    for (const text of archivedPrices) {
      expect(text).toMatch(/^USD \d+\.\d{4}\b/)
    }

    // 供应商资格 Class A–D 四类说明卡完整渲染
    const qualSection = mustQuery<HTMLElement>(host, '[data-testid="supplier-qualification-section"]')
    for (const tier of ['A', 'B', 'C', 'D'] as const) {
      const card = mustQuery<HTMLElement>(qualSection, `[data-qualification-card="${tier}"]`)
      expect(card.textContent ?? '').toContain(`Class ${tier}`)
    }

    // 全部交互按钮与操作链接均满足 >=44px 触控高度（min-h-11）
    const interactiveControls = host.querySelectorAll<HTMLElement>('button, select, a[data-action-link="true"]')
    expect(interactiveControls.length).toBeGreaterThanOrEqual(12)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.textContent ?? ''}`).toContain('min-h-11')
    }
  })
})
