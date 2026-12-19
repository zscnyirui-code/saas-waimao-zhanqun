// @vitest-environment happy-dom
// ADM-PRODUCT-CONTENT-STATES（P1 · 商户后台商品内容来源核验、包装规格、有效期到期、不公开隔离与版本对比专页 · J2-03 TDD 测试先行锁测）

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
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
const CONTENT_STATES_DIR = resolve(HERE, '../src/app/products/content-states')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type SpecSourceStatus = 'VERIFIED_FACT' | 'MANUAL_PENDING_EVIDENCE' | 'MISSING'
type SpecClaimCategory = 'GENERAL' | 'CERTIFICATION' | 'ORIGIN' | 'WARRANTY_YEARS'
type ContentValidityState = 'NORMAL' | 'EXPIRING_SOON' | 'EXPIRED'
type ProductVisibilityScope = 'INTERNAL_QUOTE_ONLY' | 'PUBLIC_STOREFRONT'
type ProductLifecycleDraftState = 'ACTIVE' | 'DRAFT_OFFLINE'
type ChangedDiffKind = 'ADDED' | 'MODIFIED' | 'REMOVED'

interface ProductSpecItem {
  readonly key: string
  readonly labelZh: string
  readonly labelEn: string
  readonly valueZh: string
  readonly valueEn: string
  readonly category: SpecClaimCategory
  readonly sourceStatus: SpecSourceStatus
  readonly sourceReference: string | null
}

interface ProductPackagingSpecs {
  readonly outerCartonDimensionsMm: {
    readonly lengthMm: number
    readonly widthMm: number
    readonly heightMm: number
  } | null
  readonly grossWeightKg: number | null
  readonly netWeightKg: number | null
  readonly unitsPerCarton: number | null
  readonly container20gpUnits: number | null
  readonly container40hqUnits: number | null
}

interface ProductVersionFieldRecord {
  readonly fieldKey: string
  readonly labelZh: string
  readonly labelEn: string
  readonly valueZh: string | null
  readonly valueEn: string | null
}

interface ProductVersionSnapshot {
  readonly versionTag: string
  readonly updatedAtIso: string
  readonly fields: readonly ProductVersionFieldRecord[]
}

interface ProductPublishedBaseline {
  readonly specs: readonly ProductSpecItem[]
  readonly packaging: ProductPackagingSpecs
  readonly validUntil: string | null
  readonly visibilityScope: ProductVisibilityScope
  readonly lifecycleState: ProductLifecycleDraftState
  readonly draftNote: string
}

interface ProductContentSkuRecord {
  readonly skuRef: string
  readonly apiTargetId: string
  readonly sku: string
  readonly modelNo: string
  readonly nameZh: string
  readonly nameEn: string
  readonly categoryZh: string
  readonly categoryEn: string
  readonly specs: readonly ProductSpecItem[]
  readonly packaging: ProductPackagingSpecs
  readonly validUntil: string | null
  readonly visibilityScope: ProductVisibilityScope
  readonly lifecycleState: ProductLifecycleDraftState
  readonly draftNote: string
  readonly draftVersion: ProductVersionSnapshot
  readonly publishedVersion: ProductVersionSnapshot
  readonly publishedBaseline: ProductPublishedBaseline
}

interface ProductContentWorkspaceContext {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly readOnly: boolean
}

interface ProductContentModelModule {
  readonly VALIDITY_EXPIRING_SOON_DAYS: number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuid: (value: string, prefix?: string) => string
  readonly buildProductContentWorkspaceContext: (input?: {
    readonly rawTenantId?: string
    readonly rawUserId?: string
    readonly readOnly?: boolean
  }) => ProductContentWorkspaceContext
  readonly evaluateSpecSourceGate: (specs: readonly ProductSpecItem[]) => {
    readonly verifiedCount: number
    readonly pendingCount: number
    readonly missingCount: number
    readonly blockingSensitiveClaims: readonly ProductSpecItem[]
    readonly canPublishSpecs: boolean
  }
  readonly normalizePackagingSpecs: (input?: Partial<ProductPackagingSpecs> | null) => ProductPackagingSpecs
  readonly evaluatePackagingSpecs: (pack: ProductPackagingSpecs) => {
    readonly hasCompleteDimensions: boolean
    readonly formattedDimensionsMm: string | null
    readonly formattedGrossWeightKg: string | null
    readonly formattedNetWeightKg: string | null
    readonly formattedUnitsPerCarton: string | null
    readonly formattedContainer20gp: string | null
    readonly formattedContainer40hq: string | null
    readonly missingFieldKeys: readonly string[]
  }
  readonly evaluateValidityStatus: (
    validUntilIso: string | null,
    referenceDateIso: string,
  ) => {
    readonly state: ContentValidityState
    readonly daysRemaining: number | null
    readonly isExpired: boolean
    readonly isExpiringSoon: boolean
  }
  readonly extendValidUntilIso: (currentValidUntilIso: string | null, referenceDateIso: string, addDays?: number) => string
  readonly evaluatePublicSwitchGate: (input: {
    readonly specs: readonly ProductSpecItem[]
    readonly validUntil: string | null
    readonly referenceDateIso: string
    readonly lifecycleState?: ProductLifecycleDraftState
  }) => {
    readonly allowed: boolean
    readonly reasons: readonly ('UNVERIFIED_SENSITIVE_CLAIMS' | 'VALIDITY_EXPIRED' | 'OFFLINE_DRAFT')[]
    readonly blockingClaimKeys: readonly string[]
    readonly validityState: ContentValidityState
  }
  readonly computeVersionDiffs: (
    draft: ProductVersionSnapshot,
    published: ProductVersionSnapshot,
  ) => readonly {
    readonly fieldKey: string
    readonly labelZh: string
    readonly labelEn: string
    readonly diffKind: ChangedDiffKind
    readonly publishedValueZh: string | null
    readonly publishedValueEn: string | null
    readonly draftValueZh: string | null
    readonly draftValueEn: string | null
  }[]
  readonly restoreDraftFromPublished: (record: ProductContentSkuRecord) => ProductContentSkuRecord
  readonly buildInitialContentStateSkus: (referenceDateIso?: string) => readonly ProductContentSkuRecord[]
}

interface ProductContentWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: ProductContentWorkspaceContext
  readonly referenceDateIso?: string
  readonly initialSkus?: readonly ProductContentSkuRecord[]
  readonly initialReadOnly?: boolean
  readonly enableLiveFetch?: boolean
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function loadContentModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(CONTENT_STATES_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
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

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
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

const INTERNAL_CODE_LEAK_RE =
  /\b(?:UI-CT-02a|CT-02|D24|UI-DK-00|A3-15|A3-06|A3-04|B2-05|B2-06|B2-07|C9-04|C9-05|L09|L12|R3|I1|O11)\b|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/

describe('ADM-PRODUCT-CONTENT-STATES · 五维商品内容状态检视、真实事实守卫与版本对比专页', () => {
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

  async function mountNode(locale: EnabledAdminLocale, node: ReactNode) {
    await act(async () => {
      root.render(withIntl(locale, node))
    })
    await flushUi()
  }

  async function mountWorkbench(props: Partial<ProductContentWorkbenchProps> = {}) {
    const mod = await loadContentModule<{ ProductContentWorkbench: ComponentType<ProductContentWorkbenchProps> }>('product-content-workbench.tsx')
    const locale = props.locale ?? 'zh-CN'
    await mountNode(
      locale,
      h(mod.ProductContentWorkbench, {
        locale,
        referenceDateIso: '2026-12-17',
        ...props,
      }),
    )
  }

  it('① 独占目录文件完备、RSC 纯模型零 use client、全量走 Tokens v2 零硬编码色值且原生 <dialog> 无冗余 ARIA', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'product-content-model.ts',
      'product-content-restore-dialog.tsx',
      'product-content-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(CONTENT_STATES_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(CONTENT_STATES_DIR, 'product-content-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(CONTENT_STATES_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(CONTENT_STATES_DIR)
    for (const name of entries) {
      if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue
      const src = readFileSync(join(CONTENT_STATES_DIR, name), 'utf8')
      expect(src, `${name} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 禁止硬编码 rgb/hsl 函数色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${name} 禁止任意像素字号类名`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${name} 禁止 100vw 横向溢出写法`).not.toMatch(/\b(?:w-screen|100vw)\b/)
      expect(src, `${name} 原生 dialog 禁止冗余 role="dialog" 或 aria-modal`).not.toMatch(/\b(?:role="dialog"|aria-modal=)/)
    }
  })

  it('② messages.zh-CN.json 与 messages.en.json 键结构 100% 递归对称、英文零中文残留、全目录零内部编号泄露', () => {
    const zhRaw = JSON.parse(readFileSync(join(CONTENT_STATES_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(CONTENT_STATES_DIR, 'messages.en.json'), 'utf8')) as unknown
    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)

    expect(Object.keys(zhFlat).length).toBeGreaterThan(35)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN 空字符串: ${k}`).not.toBe('')
      expect(v, `zh-CN 泄露内部规格代号: ${k}`).not.toMatch(INTERNAL_CODE_LEAK_RE)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空字符串: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en 泄露内部规格代号: ${k}`).not.toMatch(INTERNAL_CODE_LEAK_RE)
    }

    for (const name of readdirSync(CONTENT_STATES_DIR)) {
      const src = readFileSync(join(CONTENT_STATES_DIR, name), 'utf8')
      expect(src, `${name} 源码注释或常量不得包含内部画框代号`).not.toMatch(INTERNAL_CODE_LEAK_RE)
    }
  })

  it('③ 维度一（参数来源核验）：逐条标注“已核实事实库 / 人工录入待补证 / 缺失”，未核实敏感声明高亮阻断公开发布', async () => {
    const model = await loadContentModule<ProductContentModelModule>('product-content-model.ts')
    const skus = model.buildInitialContentStateSkus('2026-12-17')
    const ledSku = skus.find((s) => s.sku === 'SKU-LED-HB200')
    expect(ledSku).toBeDefined()
    if (!ledSku) return

    const gate = model.evaluateSpecSourceGate(ledSku.specs)
    expect(gate.verifiedCount).toBeGreaterThanOrEqual(1)
    expect(gate.pendingCount).toBeGreaterThanOrEqual(1)
    expect(gate.missingCount).toBeGreaterThanOrEqual(1)
    expect(gate.blockingSensitiveClaims.length).toBeGreaterThanOrEqual(2)
    expect(gate.canPublishSpecs).toBe(false)

    await mountWorkbench({ locale: 'zh-CN' })
    const specPanel = mustQuery<HTMLElement>(host, '[data-panel="spec-source"]')
    expect(specPanel.querySelector('[data-source-status="VERIFIED_FACT"]')).not.toBeNull()
    expect(specPanel.querySelector('[data-source-status="MANUAL_PENDING_EVIDENCE"]')).not.toBeNull()
    expect(specPanel.querySelector('[data-source-status="MISSING"]')).not.toBeNull()

    const blockingRows = specPanel.querySelectorAll('[data-sensitive-blocking="true"]')
    expect(blockingRows.length).toBe(gate.blockingSensitiveClaims.length)
    expect(specPanel.querySelector('[data-publish-gate="blocked"]')).not.toBeNull()
  })

  it('④ 维度二（包装与物流规格）：展示外箱尺寸、毛重/净重、单箱装箱数与装柜估算，缺失项诚实显示“待补充”绝不填 0', async () => {
    const model = await loadContentModule<ProductContentModelModule>('product-content-model.ts')

    // 传入 0、负数或 null 时一律归一化为缺失 null，绝不伪造 0
    const normalized = model.normalizePackagingSpecs({
      outerCartonDimensionsMm: { lengthMm: 0, widthMm: 400, heightMm: 300 },
      grossWeightKg: 0,
      netWeightKg: -2,
      unitsPerCarton: 0,
      container20gpUnits: 0,
      container40hqUnits: null,
    })
    expect(normalized.outerCartonDimensionsMm).toBeNull()
    expect(normalized.grossWeightKg).toBeNull()
    expect(normalized.netWeightKg).toBeNull()
    expect(normalized.unitsPerCarton).toBeNull()
    expect(normalized.container20gpUnits).toBeNull()
    expect(normalized.container40hqUnits).toBeNull()

    const evaluated = model.evaluatePackagingSpecs(normalized)
    expect(evaluated.formattedDimensionsMm).toBeNull()
    expect(evaluated.formattedGrossWeightKg).toBeNull()
    expect(evaluated.formattedUnitsPerCarton).toBeNull()

    await mountWorkbench({ locale: 'zh-CN' })
    const packPanel = mustQuery<HTMLElement>(host, '[data-panel="packaging-specs"]')
    const dimsEl = mustQuery<HTMLElement>(packPanel, '[data-packaging-field="outerCartonDimensionsMm"]')
    expect(dimsEl.getAttribute('data-packaging-missing')).toBe('false')
    expect(dimsEl.textContent ?? '').toContain('580')

    const missingCartonEl = mustQuery<HTMLElement>(packPanel, '[data-packaging-field="unitsPerCarton"]')
    expect(missingCartonEl.getAttribute('data-packaging-missing')).toBe('true')
    expect(missingCartonEl.textContent ?? '').toContain('待补充')
    expect(missingCartonEl.textContent ?? '').not.toMatch(/\b0\b/)

    const missing40hqEl = mustQuery<HTMLElement>(packPanel, '[data-packaging-field="container40hqUnits"]')
    expect(missing40hqEl.getAttribute('data-packaging-missing')).toBe('true')
    expect(missing40hqEl.textContent ?? '').toContain('待补充')
    expect(missing40hqEl.textContent ?? '').not.toMatch(/\b0\b/)
  })

  it('⑤ 维度三（有效期与到期提醒）：精确计算正常 / 即将到期(<=14天) / 已过期，已过期提供一键延期与下架草稿入口', async () => {
    const model = await loadContentModule<ProductContentModelModule>('product-content-model.ts')
    expect(model.VALIDITY_EXPIRING_SOON_DAYS).toBe(14)

    expect(model.evaluateValidityStatus('2027-01-31', '2026-12-17')).toEqual({
      state: 'NORMAL',
      daysRemaining: 45,
      isExpired: false,
      isExpiringSoon: false,
    })
    expect(model.evaluateValidityStatus('2026-12-31', '2026-12-17')).toEqual({
      state: 'EXPIRING_SOON',
      daysRemaining: 14,
      isExpired: false,
      isExpiringSoon: true,
    })
    expect(model.evaluateValidityStatus('2026-12-17', '2026-12-17')).toEqual({
      state: 'EXPIRING_SOON',
      daysRemaining: 0,
      isExpired: false,
      isExpiringSoon: true,
    })
    expect(model.evaluateValidityStatus('2026-12-12', '2026-12-17')).toEqual({
      state: 'EXPIRED',
      daysRemaining: -5,
      isExpired: true,
      isExpiringSoon: false,
    })

    await mountWorkbench({ locale: 'zh-CN', referenceDateIso: '2026-12-17' })

    // 默认首项 SKU-LED-HB200 为即将到期（<=14 天）
    expect(mustQuery(host, '[data-panel="validity-reminder"]').getAttribute('data-validity-state')).toBe('EXPIRING_SOON')

    // 切换到已过期的 SKU-PUMP-SS316
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-sku-selector="SKU-PUMP-SS316"]').click()
    })
    await flushUi()

    const validityPanel = mustQuery<HTMLElement>(host, '[data-panel="validity-reminder"]')
    expect(validityPanel.getAttribute('data-validity-state')).toBe('EXPIRED')

    const extendBtn = mustQuery<HTMLButtonElement>(validityPanel, '[data-action="extend-validity"]')
    const unpublishBtn = mustQuery<HTMLButtonElement>(validityPanel, '[data-action="unpublish-to-draft"]')

    // 先验证下架草稿入口
    await act(async () => {
      unpublishBtn.click()
    })
    await flushUi()
    expect(validityPanel.getAttribute('data-lifecycle-state')).toBe('DRAFT_OFFLINE')

    // 再执行一键延期 30 天（从 2026-12-17 延至 2027-01-16 -> NORMAL）
    await act(async () => {
      extendBtn.click()
    })
    await flushUi()
    expect(validityPanel.getAttribute('data-validity-state')).toBe('NORMAL')
    expect(validityPanel.textContent ?? '').toContain('2027-01-16')
  })

  it('⑥ 维度四（不公开 / 内部可见隔离）：显式展示“仅内部报价可见，不对外站公开”徽章，未核实敏感声明或已过期时硬拦截切换公开', async () => {
    await mountWorkbench({ locale: 'zh-CN', referenceDateIso: '2026-12-17' })

    // 1. SKU-LED-HB200 含未核实敏感声明 -> 硬拦截切换公开
    const isolationPanel = mustQuery<HTMLElement>(host, '[data-panel="visibility-isolation"]')
    const badge = mustQuery<HTMLElement>(isolationPanel, '[data-visibility-badge]')
    expect(badge.getAttribute('data-visibility-badge')).toBe('INTERNAL_QUOTE_ONLY')
    expect(badge.textContent ?? '').toContain('仅内部报价可见，不对外站公开')

    await act(async () => {
      mustQuery<HTMLButtonElement>(isolationPanel, '[data-action="toggle-visibility"]').click()
    })
    await flushUi()

    expect(mustQuery(isolationPanel, '[data-visibility-badge]').getAttribute('data-visibility-badge')).toBe('INTERNAL_QUOTE_ONLY')
    const blockedAlert1 = mustQuery<HTMLElement>(isolationPanel, '[role="alert"][data-gate-alert="visibility-blocked"]')
    expect(blockedAlert1.textContent ?? '').not.toBe('')

    // 2. 切换至已过期 SKU-PUMP-SS316 -> 硬拦截切换公开
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-sku-selector="SKU-PUMP-SS316"]').click()
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="toggle-visibility"]').click()
    })
    await flushUi()

    expect(mustQuery(host, '[data-visibility-badge]').getAttribute('data-visibility-badge')).toBe('INTERNAL_QUOTE_ONLY')
    expect(host.querySelector('[role="alert"][data-gate-alert="visibility-blocked"]')).not.toBeNull()

    // 3. 切换至全部敏感声明已核实且在有效期内的 SKU-VALVE-DN80 -> 允许受控公开与切回内部隔离
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-sku-selector="SKU-VALVE-DN80"]').click()
    })
    await flushUi()

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="toggle-visibility"]').click()
    })
    await flushUi()

    expect(mustQuery(host, '[data-visibility-badge]').getAttribute('data-visibility-badge')).toBe('PUBLIC_STOREFRONT')
    expect(host.querySelector('[data-gate-alert="visibility-blocked"]')).toBeNull()

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="toggle-visibility"]').click()
    })
    await flushUi()

    expect(mustQuery(host, '[data-visibility-badge]').getAttribute('data-visibility-badge')).toBe('INTERNAL_QUOTE_ONLY')
  })

  it('⑦ 维度五（草稿 vs 线上版本对比 Version Diff）：并排高亮新增/修改/删除差异，经原生 <dialog> 确认后恢复至线上版本', async () => {
    await mountWorkbench({ locale: 'zh-CN', referenceDateIso: '2026-12-17' })

    const diffPanel = mustQuery<HTMLElement>(host, '[data-panel="version-diff"]')
    expect(diffPanel.querySelector('[data-diff-kind="ADDED"]')).not.toBeNull()
    expect(diffPanel.querySelector('[data-diff-kind="MODIFIED"]')).not.toBeNull()
    expect(diffPanel.querySelector('[data-diff-kind="REMOVED"]')).not.toBeNull()
    expect(diffPanel.querySelector('[data-diff-side="published"]')).not.toBeNull()
    expect(diffPanel.querySelector('[data-diff-side="draft"]')).not.toBeNull()

    const openDialogBtn = mustQuery<HTMLButtonElement>(diffPanel, '[data-action="open-restore-dialog"]')
    openDialogBtn.focus()
    expect(document.activeElement).toBe(openDialogBtn)

    await act(async () => {
      openDialogBtn.click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#restore-published-version-dialog')
    expect(dialog.open).toBe(true)

    // 先测试 Escape 取消：不恢复线上版本，且焦点归还至触发按钮
    await act(async () => {
      const cancelEv = new Event('cancel', { cancelable: true })
      const notPrevented = dialog.dispatchEvent(cancelEv)
      if (notPrevented && dialog.open) {
        dialog.close()
      }
    })
    await flushUi()

    expect(dialog.open).toBe(false)
    expect(document.activeElement).toBe(openDialogBtn)
    expect(diffPanel.querySelectorAll('[data-diff-kind]').length).toBeGreaterThanOrEqual(3)

    // 再次打开并点击确认恢复线上版本
    await act(async () => {
      openDialogBtn.click()
    })
    await flushUi()
    expect(dialog.open).toBe(true)

    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, '[data-action="confirm-restore"]').click()
    })
    await flushUi()

    expect(dialog.open).toBe(false)
    expect(diffPanel.querySelector('[data-version-diff-empty="true"]')).not.toBeNull()
    expect(diffPanel.querySelectorAll('[data-diff-kind]').length).toBe(0)
  })

  it('⑧ 403 只读成员态：初始只读与接口返回 403 时均禁用修改控件并播报只读告警', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await mountWorkbench({ locale: 'zh-CN', initialReadOnly: true })

    const rootEl = mustQuery<HTMLElement>(host, '[data-content-states-workbench]')
    expect(rootEl.getAttribute('data-readonly-mode')).toBe('true')
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="toggle-visibility"]').disabled).toBe(true)
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="open-restore-dialog"]').disabled).toBe(true)
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="save-content-state"]').disabled).toBe(true)
    expect(mustQuery<HTMLInputElement>(host, 'input[data-field="draft-note"]').disabled).toBe(true)

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="save-content-state"]').click()
    })
    await flushUi()
    expect(fetchMock).not.toHaveBeenCalled()

    // 验证编辑态保存遇到 403 时自动降级进入只读保护态并播报 role="alert"
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'forbidden' }), { status: 403 }))
    await mountWorkbench({ locale: 'zh-CN', initialReadOnly: false })
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="save-content-state"]').click()
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mustQuery(host, '[data-content-states-workbench]').getAttribute('data-readonly-mode')).toBe('true')
    expect(host.querySelector('[role="alert"][data-alert-kind="readonly-forbidden"]')).not.toBeNull()
    expect(mustQuery<HTMLButtonElement>(host, '[data-action="save-content-state"]').disabled).toBe(true)
  })

  it('⑨ 500 保存失败保稿一键重试与防连点互斥锁（role="alert" 报错播报）', async () => {
    let resolveFirstSave: ((res: Response) => void) | undefined
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolvePromise) => {
            resolveFirstSave = resolvePromise
          }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await mountWorkbench({ locale: 'zh-CN', referenceDateIso: '2026-12-17' })

    // 切换至 SKU-VALVE-DN80 并编辑草稿备注
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-sku-selector="SKU-VALVE-DN80"]').click()
    })
    await flushUi()

    const draftNoteInput = mustQuery<HTMLInputElement>(host, 'input[data-field="draft-note"]')
    await act(async () => {
      setInputValue(draftNoteInput, '更新外箱唛头与气动执行器质保原件编号')
    })
    await flushUi()

    const saveBtn = mustQuery<HTMLButtonElement>(host, '[data-action="save-content-state"]')

    // 同一事件循环内连续点击两次保存 -> 防连点互斥锁确保仅发出 1 次请求
    await act(async () => {
      saveBtn.click()
      saveBtn.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(mustQuery(host, '[data-content-states-workbench]').getAttribute('data-save-state')).toBe('saving')

    // 首次请求返回 500 -> 播报 role="alert"，严格保留已编辑草稿，并展示一键重试按钮
    await act(async () => {
      resolveFirstSave?.(new Response(JSON.stringify({ ok: false, error: 'internal_error' }), { status: 500 }))
    })
    await flushUi()

    expect(mustQuery(host, '[data-content-states-workbench]').getAttribute('data-save-state')).toBe('error')
    expect(host.querySelector('[role="alert"][data-alert-kind="save-error"]')).not.toBeNull()
    expect(mustQuery<HTMLInputElement>(host, 'input[data-field="draft-note"]').value).toBe('更新外箱唛头与气动执行器质保原件编号')

    // 点击一键重试 -> 使用保留草稿成功保存
    const retryBtn = mustQuery<HTMLButtonElement>(host, '[data-action="retry-save"]')
    await act(async () => {
      retryBtn.click()
    })
    await flushUi()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(mustQuery(host, '[data-content-states-workbench]').getAttribute('data-save-state')).toBe('saved')
    expect(mustQuery<HTMLInputElement>(host, 'input[data-field="draft-note"]').value).toBe('更新外箱唛头与气动执行器质保原件编号')
  })

  it('⑩ 36 位 UUID 全量确定性脱敏：工作区上下文、来源引用与完整 DOM 零原始 UUID 泄露', async () => {
    const model = await loadContentModule<ProductContentModelModule>('product-content-model.ts')
    const rawTenantUuid = '7f9c2e10-4b88-4f3a-9d21-08ab34cd56ef'
    const rawUserUuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
    const rawFactUuid = '91827364-5544-4332-8110-abcdef123456'

    expect(model.containsRawUuid(rawTenantUuid)).toBe(true)
    const ctx = model.buildProductContentWorkspaceContext({
      rawTenantId: rawTenantUuid,
      rawUserId: rawUserUuid,
    })
    expect(ctx.workspaceRef).not.toMatch(RAW_UUID_RE)
    expect(ctx.operatorRef).not.toMatch(RAW_UUID_RE)

    const baseSkus = model.buildInitialContentStateSkus('2026-12-17')
    const firstSku = baseSkus[0]
    expect(firstSku).toBeDefined()
    if (!firstSku) return

    const dirtySku: ProductContentSkuRecord = {
      ...firstSku,
      skuRef: `sku-${rawTenantUuid}`,
      draftNote: `关联凭证 ${rawFactUuid}`,
      specs: firstSku.specs.map((spec, idx) => (idx === 0 ? { ...spec, sourceReference: `FACT-${rawFactUuid}` } : spec)),
    }

    await mountWorkbench({
      locale: 'zh-CN',
      initialContext: ctx,
      initialSkus: [dirtySku],
    })

    expect(host.textContent ?? '').not.toMatch(RAW_UUID_RE)
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑪ 路由鉴权（requireSession）、未开通演示守卫（LocalDemoNotice）与 loading/error 边界完备', async () => {
    const pageMod = await loadContentModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    const loadingMod = await loadContentModule<{ default: () => Promise<ReactElement> }>('loading.tsx')
    const errorMod = await loadContentModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // 1. 未开通演示会话 -> 渲染 LocalDemoNotice，不触发错误弹窗
    requireSessionMock.mockResolvedValueOnce({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: '66666666-7777-4888-9999-aaaaaaaaaaaa',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoTree = await pageMod.default()
    await mountNode('zh-CN', demoTree)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 2. 正式商户会话 -> 渲染 AppShell + 五维商品内容状态工作台，零原始 UUID
    requireSessionMock.mockResolvedValueOnce({
      tenantId: '11111111-2222-4333-8444-555555555555',
      userId: '66666666-7777-4888-9999-aaaaaaaaaaaa',
    })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const activeTree = await pageMod.default()
    await mountNode('zh-CN', activeTree)
    expect(host.querySelector('[data-content-states-workbench]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 3. loading.tsx 无障碍骨架屏且无嵌套 <main>
    const loadingTree = await loadingMod.default()
    await mountNode('zh-CN', loadingTree)
    const loadingRegion = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingRegion.getAttribute('aria-busy')).toBe('true')
    expect(loadingRegion.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    // 4. error.tsx 具备 role="alert"、min-h-11 重试按钮且绝不泄露内部 SQL/堆栈
    const resetFn = vi.fn()
    const leakyErr = Object.assign(new Error('FATAL postgres://admin:secret@db.internal:5432/prod SELECT * FROM skus'), {
      digest: 'ERR_CONTENT_502',
      stack: 'Error: secret-stack\n    at /srv/internal/ledger.ts:88:12',
    })
    await mountNode('zh-CN', h(errorMod.default, { error: leakyErr, reset: resetFn }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('SELECT * FROM skus')
    expect(host.textContent ?? '').not.toContain('secret-stack')

    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => {
      retryBtn.click()
    })
    expect(resetFn).toHaveBeenCalledTimes(1)
  })

  it('⑫ 英文（en）全链路零中文字符残留、全部交互控件 min-h-11（>=44px）与 1440/390 双视口流体防溢出', async () => {
    await mountWorkbench({ locale: 'en', referenceDateIso: '2026-12-17' })

    const rootWorkbench = mustQuery<HTMLElement>(host, '[data-content-states-workbench]')
    expect(rootWorkbench.className).toContain('min-w-0')

    for (const skuCode of ['SKU-LED-HB200', 'SKU-PUMP-SS316', 'SKU-VALVE-DN80']) {
      await act(async () => {
        mustQuery<HTMLButtonElement>(host, `[data-sku-selector="${skuCode}"]`).click()
      })
      await flushUi()
      expect(host.textContent ?? '', `${skuCode} 英文态不得残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(host.innerHTML, `${skuCode} 不得泄漏 36 位 UUID`).not.toMatch(RAW_UUID_RE)
    }

    // 打开恢复线上版本原生 <dialog> 检查英文零中文与按钮触控尺寸
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-sku-selector="SKU-LED-HB200"]').click()
    })
    await flushUi()
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, '[data-action="open-restore-dialog"]').click()
    })
    await flushUi()

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const interactiveControls = rootWorkbench.querySelectorAll<HTMLElement>('button, input, select, a[href]')
    expect(interactiveControls.length).toBeGreaterThanOrEqual(8)
    for (const ctrl of interactiveControls) {
      expect(ctrl.className, `控件缺少 min-h-11 触控高度: ${ctrl.tagName} ${ctrl.outerHTML.slice(0, 80)}`).toContain('min-h-11')
    }
  })
})
