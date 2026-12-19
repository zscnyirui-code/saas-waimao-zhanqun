// @vitest-environment happy-dom
// ADM-WALLET-REFUND-INVOICE-UI（P1 · J2-03 TDD 先红后锁验收测试）：
// 1. 独占路径 apps/admin/src/app/wallet/refund-invoice-sample/** 架构边界、纯 RSC 领域模型零 'use client'、Tokens v2 零硬编码色值与零 100vw；
// 2. messages.{zh-CN,en}.json 100% 递归对称、英文零中文残留、零税率数字、零内部规格/阻塞代号泄露，并兼容繁中文案映射；
// 3. loading.tsx / 'use client' error.tsx 边界脱敏与 page.tsx 鉴权（requireSession + LocalDemoNotice + 钱包导航）；
// 4. 纯领域模型：退款金额逐字直出零重算、36 位 UUID 全量脱敏、争议字数校验、税率字样剥离与受信 HTTPS PDF 白名单判定；
// 5. 未用余额退款：服务端权威金额与不可退运营补偿/赠送明细逐字展示、原生 <dialog>（showModal + aria-labelledby，零冗余 role/aria-modal）二次确认防重复提交与 refund_pending 回执；
// 6. 单笔消耗争议：选择用量行、不足字数无障碍拦截、POST /api/wallet/usage/:id/disputes 提交、ticket 工单号回执与一键复制反馈；
// 7. 开票申请登记：POST /api/wallet/invoices 提交进入 invoice_pending 回执，诚实标注仅登记申请且全界面与回执零税率百分比渲染；
// 8. 已开具样票 record / preview 态：GET /api/wallet/invoices/:id 展示样票编号、时间、抬头、票面金额与受信 PDF 元数据（文件名、字节大小、SHA-256 摘要片段、受控预览信息）；
// 9. 已开具样票 blocked 安全拦截态：attachmentStatus='blocked' 或非受信 HTTPS 白名单 URL 时显式渲染拦截提示（绝不留白），且 DOM 中严格 0 个 <a download> 与 0 个不可信链接；
// 10. 403 只读角色权限门禁与提交失败保留草稿（含 sessionStorage）可重试闭环；
// 11. 中英（及繁中兼容）无缝切换、1440/390 双视口防横向溢出契约与全部交互控件 min-h-11（>=44px）触控目标。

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
const FEATURE_DIR = resolve(HERE, '../src/app/wallet/refund-invoice-sample')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const LEAKED_SPEC_CODE_RE =
  /\b(?:UI-DX-\d+|UI-OV-\d+[a-z]?|UI-DK-\d+|F06W|F06|D30|A5-\d+|B-010|B-007|B-005|B-008|OX01|OX13|L09|L12|O11|I1)\b|·\s*R3\b|[（(]R3[）)]|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率/
const TAX_RATE_PERCENT_RE = /\d+(?:\.\d+)?\s*%|\bVAT\s*%?/i

type SupportedWorkbenchLocale = EnabledAdminLocale | 'zh-TW'
type DisputeCategory = 'DUPLICATE_DEDUCTION' | 'FAILED_TASK_CHARGED' | 'QUANTITY_MISMATCH' | 'OTHER_BILLING_ISSUE'
type UsageLineStatus = 'settled' | 'disputed' | 'pending'

interface ServerRefundQuoteInput {
  readonly refundableTopupDisplay: string
  readonly channelFeeDeductionDisplay: string
  readonly nonRefundableGrantDisplay: string
  readonly estimatedNetRefundDisplay: string
  readonly originalChannelDisplay?: string
  readonly canSubmitRefund?: boolean
  readonly feeBreakdown?: readonly {
    readonly id?: string
    readonly label: string
    readonly amountDisplay: string
    readonly note?: string
  }[]
  readonly nonRefundableItems?: readonly {
    readonly id?: string
    readonly label: string
    readonly amountDisplay: string
    readonly reason?: string
  }[]
}

interface ServerUsageLineInput {
  readonly id: string
  readonly title: string
  readonly serviceModule?: string
  readonly occurredAt: string
  readonly quantityDisplay?: string
  readonly billedAmountDisplay: string
  readonly status?: UsageLineStatus
}

interface ServerIssuedSampleRecordInput {
  readonly id: string
  readonly sampleNo: string
  readonly issuedAt: string
  readonly invoiceTitle: string
  readonly faceAmountDisplay: string
  readonly attachmentStatus?: 'ready' | 'trusted' | 'preview' | 'blocked'
}

interface ServerIssuedSampleDetailInput extends ServerIssuedSampleRecordInput {
  readonly attachmentUrl?: string | null
  readonly fileName?: string | null
  readonly byteSize?: number | null
  readonly sha256?: string | null
  readonly signatureVerified?: boolean | null
  readonly scanStatus?: string | null
  readonly previewNote?: string | null
  readonly blockReason?: string | null
}

interface ServerWorkbenchSnapshotInput {
  readonly serviceConnected?: boolean
  readonly canManageWallet?: boolean
  readonly readOnlyRole?: boolean
  readonly refundQuote?: ServerRefundQuoteInput | null
  readonly usageItems?: readonly ServerUsageLineInput[]
  readonly issuedSamples?: readonly ServerIssuedSampleRecordInput[]
}

interface WalletRefundInvoiceWorkbenchProps {
  readonly locale: SupportedWorkbenchLocale
  readonly scopeKey?: string
  readonly autoFetch?: boolean
  readonly initialSnapshot?: ServerWorkbenchSnapshotInput | null
}

interface WalletRefundInvoiceWorkbenchModule {
  readonly WalletRefundInvoiceWorkbench: ComponentType<WalletRefundInvoiceWorkbenchProps>
}

interface WalletRefundInvoicePageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletRefundInvoiceModelModule {
  readonly MIN_DISPUTE_REASON_LENGTH: number
  readonly TRUSTED_SAMPLE_PDF_HOSTS: readonly string[]
  readonly containsRawUuid: (value: string) => boolean
  readonly maskUuidToShortRef: (rawId: string, prefix: 'RFD' | 'USG' | 'TCK' | 'INV' | 'SMP' | 'FEE' | 'GRT' | 'SCP') => string
  readonly buildScopeHashKey: (tenantId: string, userId: string, locale: string) => string
  readonly resolveWorkbenchCopy: (locale: string) => Record<string, unknown>
  readonly normalizeRefundQuote: (raw: ServerRefundQuoteInput) => {
    readonly refundableTopupDisplay: string
    readonly channelFeeDeductionDisplay: string
    readonly nonRefundableGrantDisplay: string
    readonly estimatedNetRefundDisplay: string
    readonly originalChannelDisplay: string
    readonly canSubmitRefund: boolean
    readonly nonRefundableItems: readonly { readonly shortRef: string; readonly label: string; readonly amountDisplay: string; readonly reason: string }[]
    readonly feeBreakdown: readonly { readonly shortRef: string; readonly label: string; readonly amountDisplay: string; readonly note: string }[]
  }
  readonly normalizeUsageLines: (items: readonly ServerUsageLineInput[] | null | undefined) => readonly {
    readonly apiId: string
    readonly shortRef: string
    readonly title: string
    readonly billedAmountDisplay: string
    readonly canDispute: boolean
  }[]
  readonly validateDisputeDraft: (input: {
    readonly selectedUsage: { readonly canDispute: boolean } | null
    readonly category: DisputeCategory
    readonly reason: string
  }) => { readonly ok: boolean; readonly errors?: Record<string, string> }
  readonly normalizeInvoicePendingReceipt: (
    raw: Record<string, unknown>,
    draft: { readonly taxId: string; readonly invoiceTitle: string; readonly amountRangeNote: string; readonly contactEmail?: string },
  ) => {
    readonly state: 'invoice_pending'
    readonly registrationNo: string
    readonly taxId: string
    readonly invoiceTitle: string
    readonly amountRangeNote: string
  }
  readonly isTrustedSamplePdfUrl: (rawUrl: string | null | undefined) => boolean
  readonly evaluateIssuedSampleDetail: (raw: ServerIssuedSampleDetailInput) => {
    readonly viewState: 'preview' | 'blocked'
    readonly sampleNo: string
    readonly faceAmountDisplay: string
    readonly pdfMeta: {
      readonly fileName: string
      readonly byteSize: number
      readonly byteSizeDisplay: string
      readonly sha256Snippet: string
      readonly previewNote: string
      readonly safePreviewUrl: string
    } | null
  }
}

async function loadFeatureModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(FEATURE_DIR, fileName))) as T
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

function collectKeyShape(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map((item) => collectKeyShape(item))
  if (obj && typeof obj === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
      sorted[key] = collectKeyShape((obj as Record<string, unknown>)[key])
    }
    return sorted
  }
  return typeof obj
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, nextValue: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  descriptor?.set?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi() {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  })
}

const SAMPLE_SNAPSHOT: ServerWorkbenchSnapshotInput = {
  serviceConnected: true,
  canManageWallet: true,
  readOnlyRole: false,
  refundQuote: {
    // 故意构造 2400.00 - 14.40 != 2381.05 的后端权威金额，验证前端绝不自行用减法或费率重算！
    refundableTopupDisplay: '¥2,400.00',
    channelFeeDeductionDisplay: '¥14.40',
    nonRefundableGrantDisplay: '¥500.00',
    estimatedNetRefundDisplay: '¥2,381.05',
    originalChannelDisplay: '招商银行对公基本户（尾号 6619）原路退回',
    canSubmitRefund: true,
    feeBreakdown: [
      {
        id: '11111111-2222-4333-8444-555555555555',
        label: '原充值通道结算手续费',
        amountDisplay: '¥14.40',
        note: '由收单通道按笔核定扣除',
      },
    ],
    nonRefundableItems: [
      {
        id: '22222222-3333-4444-8555-666666666666',
        label: '新客启航赠送体验额度',
        amountDisplay: '¥300.00',
        reason: '平台营销赠送额度仅限抵扣按量消耗，不可折现退回',
      },
      {
        id: '33333333-4444-4555-8666-777777777777',
        label: '运营服务补偿额度',
        amountDisplay: '¥200.00',
        reason: '服务等级协议补偿金不可提现或退款',
      },
    ],
  },
  usageItems: [
    {
      id: '550e8400-e29b-41d4-a716-446655440099',
      title: '多语种产品目录智能译制批次 #18',
      serviceModule: '多语内容生成',
      occurredAt: '2026-12-16 14:22 UTC',
      quantityDisplay: '48,200 Tokens',
      billedAmountDisplay: '¥38.56',
      status: 'settled',
    },
    {
      id: '660e8400-e29b-41d4-a716-446655440088',
      title: '海外社媒图文排期生成 #07',
      serviceModule: '社媒内容排期',
      occurredAt: '2026-12-15 09:10 UTC',
      quantityDisplay: '12 次生成',
      billedAmountDisplay: '¥19.20',
      status: 'disputed',
    },
  ],
  issuedSamples: [
    {
      id: '770e8400-e29b-41d4-a716-446655440077',
      sampleNo: 'SMP-202612-008',
      issuedAt: '2026-12-10 10:30 UTC',
      invoiceTitle: '深圳市远航精密智造有限公司',
      faceAmountDisplay: '¥1,680.00',
      attachmentStatus: 'ready',
    },
    {
      id: '880e8400-e29b-41d4-a716-446655440066',
      sampleNo: 'SMP-202611-003',
      issuedAt: '2026-11-28 16:05 UTC',
      invoiceTitle: '深圳市远航精密智造有限公司',
      faceAmountDisplay: '¥920.00',
      attachmentStatus: 'blocked',
    },
  ],
}

describe('ADM-WALLET-REFUND-INVOICE-UI · 未用余额退款、单笔争议回执、无税率开票登记与样票安全预览工作台', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    window.sessionStorage.clear()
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
    await flushUi()
  }

  async function mountWorkbench(props: WalletRefundInvoiceWorkbenchProps) {
    const mod = await loadFeatureModule<WalletRefundInvoiceWorkbenchModule>('wallet-refund-invoice-workbench.tsx')
    const intlLocale: EnabledAdminLocale = props.locale === 'en' ? 'en' : 'zh-CN'
    await mountWithIntl(intlLocale, h(mod.WalletRefundInvoiceWorkbench, props))
  }

  it('① 独占路径文件齐全、纯 RSC 领域模型无 use client、Tokens v2 零硬编码色值与零 100vw', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-refund-invoice-model.ts',
      'wallet-refund-confirm-dialog.tsx',
      'wallet-issued-sample-panel.tsx',
      'wallet-refund-invoice-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(FEATURE_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    for (const rscFile of ['page.tsx', 'loading.tsx', 'wallet-refund-invoice-model.ts']) {
      const src = readFileSync(join(FEATURE_DIR, rscFile), 'utf8')
      expect(src, `${rscFile} 不得声明 'use client'`).not.toMatch(/['"]use client['"]/)
    }

    for (const clientFile of ['error.tsx', 'wallet-refund-confirm-dialog.tsx', 'wallet-issued-sample-panel.tsx', 'wallet-refund-invoice-workbench.tsx']) {
      const src = readFileSync(join(FEATURE_DIR, clientFile), 'utf8').trimStart()
      expect(src, `${clientFile} 必须以 'use client' 开头`).toMatch(/^['"]use client['"]/)
    }

    const codeFiles = readdirSync(FEATURE_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(codeFiles.length).toBeGreaterThanOrEqual(7)
    for (const name of codeFiles) {
      const src = readFileSync(join(FEATURE_DIR, name), 'utf8')
      expect(src, `${name} 禁止硬编码十六进制色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${name} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${name} 禁止非语义 Tailwind 色板`).not.toMatch(
        /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/,
      )
      expect(src, `${name} 禁止 100vw 引发横向滚动条`).not.toContain('100vw')
      expect(src, `${name} 禁止泄露内部规格或阻塞编号`).not.toMatch(LEAKED_SPEC_CODE_RE)
    }
  })

  it('② messages.{zh-CN,en}.json 100% 递归对称、英文零中文、零税率数字、零内部代号且兼容 zh-TW 文案映射', async () => {
    const zhRaw = JSON.parse(readFileSync(join(FEATURE_DIR, 'messages.zh-CN.json'), 'utf8')) as unknown
    const enRaw = JSON.parse(readFileSync(join(FEATURE_DIR, 'messages.en.json'), 'utf8')) as unknown

    expect(collectKeyShape(zhRaw)).toEqual(collectKeyShape(enRaw))

    const zhFlat = flattenStrings(zhRaw)
    const enFlat = flattenStrings(enRaw)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())
    expect(Object.keys(zhFlat).length).toBeGreaterThan(40)

    for (const [key, val] of Object.entries(zhFlat)) {
      expect(val.trim(), `zh-CN#${key} 不得为空`).not.toBe('')
      expect(val, `zh-CN#${key} 禁止泄露内部编号`).not.toMatch(LEAKED_SPEC_CODE_RE)
      expect(val, `zh-CN#${key} 禁止出现任何税率百分比`).not.toMatch(TAX_RATE_PERCENT_RE)
    }
    for (const [key, val] of Object.entries(enFlat)) {
      expect(val.trim(), `en#${key} 不得为空`).not.toBe('')
      expect(val, `en#${key} 英文不得残留中文字符`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(val, `en#${key} 禁止泄露内部编号`).not.toMatch(LEAKED_SPEC_CODE_RE)
      expect(val, `en#${key} 禁止出现任何税率百分比`).not.toMatch(TAX_RATE_PERCENT_RE)
    }

    const model = await loadFeatureModule<WalletRefundInvoiceModelModule>('wallet-refund-invoice-model.ts')
    const twCopy = flattenStrings(model.resolveWorkbenchCopy('zh-TW'))
    expect(Object.keys(twCopy).sort()).toEqual(Object.keys(zhFlat).sort())
    expect(JSON.stringify(twCopy)).toContain('開票')
  })

  it('③ loading.tsx / error.tsx 路由状态边界脱敏与 page.tsx 鉴权及未开通演示守卫', async () => {
    const loadingMod = await loadFeatureModule<{ default: ComponentType }>('loading.tsx')
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const loadingRegion = mustQuery<HTMLElement>(host, '[data-route-state="loading"]')
    expect(loadingRegion.getAttribute('aria-busy')).toBe('true')
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadFeatureModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetFn = vi.fn()
    const internalErr = Object.assign(new Error('FATAL db.internal SELECT * FROM wallet_refunds'), { digest: 'DIGEST_771' })
    await mountWithIntl('zh-CN', h(errorMod.default, { error: internalErr, reset: resetFn }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('SELECT * FROM wallet_refunds')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetFn).toHaveBeenCalledTimes(1)

    // page.tsx：未开通本地演示租户 -> LocalDemoNotice，不触发业务 fetch
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    requireSessionMock.mockResolvedValueOnce({ tenantId: '123e4567-e89b-12d3-a456-426614174000', userId: 'u-demo' })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const pageMod = await loadFeatureModule<WalletRefundInvoicePageModule>('page.tsx')
    const demoTree = await pageMod.default()
    await mountWithIntl('zh-CN', demoTree)
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()

    // page.tsx：正常已开通会话 -> 挂载工作台与钱包子导航，且不泄漏租户原始 UUID
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_SNAPSHOT), { status: 200 }))
    requireSessionMock.mockResolvedValueOnce({ tenantId: '123e4567-e89b-12d3-a456-426614174000', userId: 'u-owner' })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(false)
    const liveTree = await pageMod.default()
    await mountWithIntl('zh-CN', liveTree)
    expect(host.querySelector('a[href="/wallet"]')).not.toBeNull()
    expect(host.querySelector('a[href="/wallet/billing"]')).not.toBeNull()
    expect(host.querySelector('[data-workbench="wallet-refund-invoice-sample"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('④ 纯领域模型：退款金额逐字直出零重算、UUID 确定性脱敏、税率剥离与受信 HTTPS PDF 白名单判定', async () => {
    const model = await loadFeatureModule<WalletRefundInvoiceModelModule>('wallet-refund-invoice-model.ts')

    const quote = model.normalizeRefundQuote({
      refundableTopupDisplay: '¥1,500.00',
      channelFeeDeductionDisplay: '¥9.00',
      nonRefundableGrantDisplay: '¥200.00',
      estimatedNetRefundDisplay: '¥1,477.77（服务端权威核定净额）',
      nonRefundableItems: [{ id: '990e8400-e29b-41d4-a716-446655440011', label: '补偿金', amountDisplay: '¥200.00' }],
    })
    expect(quote.refundableTopupDisplay).toBe('¥1,500.00')
    expect(quote.channelFeeDeductionDisplay).toBe('¥9.00')
    expect(quote.nonRefundableGrantDisplay).toBe('¥200.00')
    expect(quote.estimatedNetRefundDisplay).toBe('¥1,477.77（服务端权威核定净额）')
    expect(model.containsRawUuid(quote.nonRefundableItems[0]?.shortRef ?? '')).toBe(false)

    const masked = model.maskUuidToShortRef('550e8400-e29b-41d4-a716-446655440099', 'USG')
    expect(masked).toMatch(/^USG-[A-Z0-9]{8}$/)
    expect(model.containsRawUuid(masked)).toBe(false)

    // 争议理由不足最小字数拦截
    const badDispute = model.validateDisputeDraft({
      selectedUsage: { canDispute: true },
      category: 'DUPLICATE_DEDUCTION',
      reason: '太短了',
    })
    expect(badDispute.ok).toBe(false)

    // 开票回执剥离任何后端意外携带的税率百分比字样
    const invReceipt = model.normalizeInvoicePendingReceipt(
      { registrationNo: 'INV-REG-901', taxRate: '13%', note: '税率 6%' },
      { taxId: '91440300MA5FX8892Q', invoiceTitle: '远航精密', amountRangeNote: '人民币 1000-2000 元 (6% VAT)' },
    )
    expect(JSON.stringify(invReceipt)).not.toMatch(TAX_RATE_PERCENT_RE)

    // 受信 HTTPS PDF 白名单判定
    const trustedHost = model.TRUSTED_SAMPLE_PDF_HOSTS[0]
    expect(model.isTrustedSamplePdfUrl(`https://${trustedHost}/invoices/SMP-202612-008.pdf`)).toBe(true)
    expect(model.isTrustedSamplePdfUrl(`http://${trustedHost}/invoices/SMP-202612-008.pdf`)).toBe(false)
    expect(model.isTrustedSamplePdfUrl('https://evil-mirror.example.org/invoices/SMP-202612-008.pdf')).toBe(false)
    expect(model.isTrustedSamplePdfUrl('javascript:alert(1)')).toBe(false)
  })

  it('⑤ 未用余额退款：服务端金额与不可退补偿明细逐字直出、原生 <dialog> 二次确认防重复提交与 refund_pending 回执', async () => {
    let resolvePost!: (res: Response) => void
    const fetchSpy = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolvePost = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: false,
      initialSnapshot: SAMPLE_SNAPSHOT,
    })

    const refundSection = mustQuery<HTMLElement>(host, 'section[data-section="unused-balance-refund"]')
    expect(refundSection.getAttribute('data-refund-state')).toBe('quote')
    // 严格核对后端逐字金额：2,400.00 / 14.40 / 500.00 / 2,381.05（绝非前端减法算出的 2,385.60 或 1,885.60）
    expect(mustQuery<HTMLElement>(refundSection, '[data-refund-field="refundable-topup"]').textContent).toBe('¥2,400.00')
    expect(mustQuery<HTMLElement>(refundSection, '[data-refund-field="channel-fee"]').textContent).toBe('¥14.40')
    expect(mustQuery<HTMLElement>(refundSection, '[data-refund-field="non-refundable-grant"]').textContent).toBe('¥500.00')
    expect(mustQuery<HTMLElement>(refundSection, '[data-refund-field="estimated-net"]').textContent).toBe('¥2,381.05')
    expect(refundSection.textContent).not.toContain('2,385.60')
    expect(refundSection.textContent).not.toContain('1,885.60')

    // 不可退的运营补偿与赠送额度明细项完整展示
    const grantItems = refundSection.querySelectorAll('[data-refund-grant-list] [data-grant-item]')
    expect(grantItems).toHaveLength(2)
    expect(refundSection.textContent).toContain('新客启航赠送体验额度')
    expect(refundSection.textContent).toContain('运营服务补偿额度')

    // 打开原生 <dialog> 二次确认模态框（showModal + aria-labelledby，零 role="dialog" 或 aria-modal）
    const openBtn = mustQuery<HTMLButtonElement>(refundSection, 'button[data-action="open-refund-dialog"]')
    await act(async () => openBtn.click())
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-refund-confirm-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    const labelledBy = dialogEl.getAttribute('aria-labelledby') ?? ''
    expect(labelledBy).not.toBe('')
    expect(dialogEl.querySelector(`#${CSS.escape(labelledBy)}`)).not.toBeNull()
    expect(mustQuery<HTMLElement>(dialogEl, '[data-dialog-refund-field="estimated-net"]').textContent).toBe('¥2,381.05')
    expect(fetchSpy).not.toHaveBeenCalled()

    // 取消关闭不发请求
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="cancel-refund-dialog"]').click()
    })
    await flushUi()
    expect(dialogEl.open).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()

    // 重新打开并快速连续点击两次确认 -> 防重复提交守卫确保仅发出 1 次 POST /api/wallet/refunds
    await act(async () => openBtn.click())
    await flushUi()
    expect(dialogEl.open).toBe(true)
    const confirmBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-submit-refund"]')
    await act(async () => {
      confirmBtn.click()
      confirmBtn.click()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/wallet/refunds')
    expect((fetchSpy.mock.calls[0]?.[1] as RequestInit)?.method).toBe('POST')
    expect(confirmBtn.disabled).toBe(true)

    await act(async () => {
      resolvePost(
        new Response(
          JSON.stringify({
            status: 'refund_pending',
            applicationNo: 'RFD-20261217-0108',
            refundableTopupDisplay: '¥2,400.00',
            channelFeeDeductionDisplay: '¥14.40',
            nonRefundableGrantDisplay: '¥500.00',
            estimatedNetRefundDisplay: '¥2,381.05',
            returnRouteDisplay: '招商银行对公基本户（尾号 6619）原路退回',
            submittedAt: '2026-12-17 10:15 UTC',
          }),
          { status: 201 },
        ),
      )
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    expect(refundSection.getAttribute('data-refund-state')).toBe('refund_pending')
    const receiptEl = mustQuery<HTMLElement>(refundSection, '[data-refund-receipt="refund_pending"]')
    expect(receiptEl.textContent).toContain('RFD-20261217-0108')
    expect(receiptEl.textContent).toContain('¥2,381.05')
    expect(receiptEl.textContent).toContain('招商银行对公基本户（尾号 6619）原路退回')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑥ 单笔消耗争议：选择用量行、不足字数无障碍拦截、POST /api/wallet/usage/:id/disputes 提交、工单号回执与一键复制反馈', async () => {
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'ticket',
          ticketNo: 'TCK-20261217-7742',
          submittedAt: '2026-12-17 10:20 UTC',
        }),
        { status: 201 },
      ),
    )
    vi.stubGlobal('fetch', fetchSpy)

    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: false,
      initialSnapshot: SAMPLE_SNAPSHOT,
    })

    // DOM 内绝不暴露 36 位原始用量 UUID
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    const disputeSection = mustQuery<HTMLElement>(host, 'section[data-section="single-usage-dispute"]')
    expect(disputeSection.getAttribute('data-dispute-state')).toBe('form')

    // 选择第一条 settled 用量明细行
    const selectBtns = disputeSection.querySelectorAll<HTMLButtonElement>('button[data-action="select-usage-line"]')
    expect(selectBtns.length).toBeGreaterThanOrEqual(1)
    await act(async () => selectBtns[0]?.click())
    await flushUi()

    const reasonInput = mustQuery<HTMLTextAreaElement>(disputeSection, 'textarea[name="disputeReason"]')
    const submitBtn = mustQuery<HTMLButtonElement>(disputeSection, 'button[data-action="submit-usage-dispute"]')

    // 字数不足（< 10 字）时前端无障碍报错拦截，不发 POST
    await act(async () => setInputValue(reasonInput, '重复扣费'))
    await act(async () => submitBtn.click())
    await flushUi()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true')
    expect(disputeSection.querySelector('[role="alert"]')).not.toBeNull()

    // 填写充足争议原因并提交 -> 精准请求 POST /api/wallet/usage/:id/disputes
    const fullReason = '同一批次多语种产品目录译制任务因网关超时自动重试，账单出现了两条重复的按量扣费记录'
    await act(async () => setInputValue(reasonInput, fullReason))
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/wallet/usage/550e8400-e29b-41d4-a716-446655440099/disputes')
    expect((fetchSpy.mock.calls[0]?.[1] as RequestInit)?.method).toBe('POST')

    // 切入 ticket 已受理回执态，展示 TCK-20261217-7742 并支持一键复制 + 无障碍状态反馈
    expect(disputeSection.getAttribute('data-dispute-state')).toBe('ticket')
    const receiptEl = mustQuery<HTMLElement>(disputeSection, '[data-dispute-receipt="ticket"]')
    expect(mustQuery<HTMLElement>(receiptEl, '[data-dispute-field="ticket-no"]').textContent).toBe('TCK-20261217-7742')

    const copyBtn = mustQuery<HTMLButtonElement>(receiptEl, 'button[data-action="copy-dispute-ticket"]')
    expect(copyBtn.className).toContain('min-h-11')
    await act(async () => copyBtn.click())
    await flushUi()

    expect(writeTextMock).toHaveBeenCalledWith('TCK-20261217-7742')
    const copyStatus = mustQuery<HTMLElement>(receiptEl, '[data-dispute-copy-status][role="status"]')
    expect(copyStatus.textContent).toContain('TCK-20261217-7742')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑦ 开票申请登记：POST /api/wallet/invoices 进入 invoice_pending 回执、诚实标注仅登记申请且零税率数字渲染', async () => {
    // 故意在模拟响应中混入 taxRate / vatPercent 字段，验证前端严格剥离绝不渲染任何税率百分比
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: 'invoice_pending',
          registrationNo: 'INV-REG-20261217-033',
          taxRate: '6%',
          vatPercent: '13%',
          submittedAt: '2026-12-17 10:30 UTC',
        }),
        { status: 201 },
      ),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: false,
      initialSnapshot: SAMPLE_SNAPSHOT,
    })

    const invoiceSection = mustQuery<HTMLElement>(host, 'section[data-section="invoice-application"]')
    expect(invoiceSection.getAttribute('data-invoice-state')).toBe('form')

    // 表单态即显著标注诚实降级声明，且无任何税率百分比
    const honestyNotice = mustQuery<HTMLElement>(invoiceSection, '[data-invoice-honesty-notice]')
    expect(honestyNotice.textContent).toContain('当前仅登记开票申请，正式开票主体核定后按序开具')
    expect(invoiceSection.textContent).not.toMatch(TAX_RATE_PERCENT_RE)

    const taxIdInput = mustQuery<HTMLInputElement>(invoiceSection, 'input[name="taxId"]')
    const titleInput = mustQuery<HTMLInputElement>(invoiceSection, 'input[name="invoiceTitle"]')
    const rangeInput = mustQuery<HTMLInputElement>(invoiceSection, 'input[name="amountRangeNote"]')
    const submitBtn = mustQuery<HTMLButtonElement>(invoiceSection, 'button[data-action="submit-invoice-application"]')

    // 空表单提交无障碍拦截
    await act(async () => submitBtn.click())
    await flushUi()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(taxIdInput.getAttribute('aria-invalid')).toBe('true')
    expect(invoiceSection.querySelector('[role="alert"]')).not.toBeNull()

    // 填写税号、开票抬头与金额区间说明并提交
    await act(async () => {
      setInputValue(taxIdInput, '91440300MA5FX8892Q')
      setInputValue(titleInput, '深圳市远航精密智造有限公司')
      setInputValue(rangeInput, '2026-11 至 2026-12 已结算按量消耗人民币 1,200.00 至 2,000.00 元')
    })
    await act(async () => submitBtn.click())
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/wallet/invoices')
    expect((fetchSpy.mock.calls[0]?.[1] as RequestInit)?.method).toBe('POST')

    expect(invoiceSection.getAttribute('data-invoice-state')).toBe('invoice_pending')
    const receiptEl = mustQuery<HTMLElement>(invoiceSection, '[data-invoice-receipt="invoice_pending"]')
    expect(mustQuery<HTMLElement>(receiptEl, '[data-invoice-field="registration-no"]').textContent).toBe('INV-REG-20261217-033')
    expect(invoiceSection.textContent).toContain('当前仅登记开票申请，正式开票主体核定后按序开具')
    expect(invoiceSection.textContent).not.toMatch(TAX_RATE_PERCENT_RE)
  })

  it('⑧ 已开具样票 record -> preview 态：GET /api/wallet/invoices/:id 展示样票记录与受信 PDF 元数据', async () => {
    const model = await loadFeatureModule<WalletRefundInvoiceModelModule>('wallet-refund-invoice-model.ts')
    const trustedHost = model.TRUSTED_SAMPLE_PDF_HOSTS[0]
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: '770e8400-e29b-41d4-a716-446655440077',
          sampleNo: 'SMP-202612-008',
          issuedAt: '2026-12-10 10:30 UTC',
          invoiceTitle: '深圳市远航精密智造有限公司',
          faceAmountDisplay: '¥1,680.00',
          attachmentStatus: 'ready',
          signatureVerified: true,
          scanStatus: 'clean',
          fileName: 'SMP-202612-008.pdf',
          byteSize: 245760,
          sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
          attachmentUrl: `https://${trustedHost}/samples/2026-12/SMP-202612-008.pdf`,
          previewNote: '已通过平台签名与病毒扫描核验，仅作账单对账样票参考',
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: false,
      initialSnapshot: SAMPLE_SNAPSHOT,
    })

    const sampleSection = mustQuery<HTMLElement>(host, 'section[data-section="issued-sample-preview"]')
    expect(sampleSection.getAttribute('data-sample-state')).toBe('record')
    expect(sampleSection.textContent).toContain('SMP-202612-008')
    expect(sampleSection.textContent).toContain('¥1,680.00')

    const inspectBtns = sampleSection.querySelectorAll<HTMLButtonElement>('button[data-action="inspect-issued-sample"]')
    expect(inspectBtns.length).toBe(2)
    await act(async () => inspectBtns[0]?.click())
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/wallet/invoices/770e8400-e29b-41d4-a716-446655440077')

    expect(sampleSection.getAttribute('data-sample-state')).toBe('preview')
    const previewPanel = mustQuery<HTMLElement>(sampleSection, '[data-sample-preview-panel]')
    expect(mustQuery<HTMLElement>(previewPanel, '[data-pdf-meta="file-name"]').textContent).toContain('SMP-202612-008.pdf')
    expect(mustQuery<HTMLElement>(previewPanel, '[data-pdf-meta="byte-size"]').textContent).toContain('245,760')
    expect(mustQuery<HTMLElement>(previewPanel, '[data-pdf-meta="sha256-snippet"]').textContent).toContain('9f86d081884c')
    expect(mustQuery<HTMLElement>(previewPanel, '[data-pdf-meta="preview-note"]').textContent).toContain('已通过平台签名与病毒扫描核验')
    expect(previewPanel.querySelector('a[download]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
  })

  it('⑨ 已开具样票 blocked 安全拦截态：attachmentStatus=blocked 与非受信 URL 双场景显式拦截提示且 DOM 严格 0 个 <a download>', async () => {
    const fetchSpy = vi
      .fn()
      // 场景 A：后端标记 attachmentStatus = 'blocked'
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '880e8400-e29b-41d4-a716-446655440066',
            sampleNo: 'SMP-202611-003',
            issuedAt: '2026-11-28 16:05 UTC',
            invoiceTitle: '深圳市远航精密智造有限公司',
            faceAmountDisplay: '¥920.00',
            attachmentStatus: 'blocked',
            signatureVerified: false,
            fileName: 'tampered-sample.pdf',
            byteSize: 102400,
            sha256: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
            attachmentUrl: 'https://untrusted-origin.example.net/tampered-sample.pdf',
          }),
          { status: 200 },
        ),
      )
      // 场景 B：后端状态虽为 ready，但 URL 为非 HTTPS 非白名单不可信源
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '770e8400-e29b-41d4-a716-446655440077',
            sampleNo: 'SMP-202612-008',
            issuedAt: '2026-12-10 10:30 UTC',
            invoiceTitle: '深圳市远航精密智造有限公司',
            faceAmountDisplay: '¥1,680.00',
            attachmentStatus: 'ready',
            signatureVerified: true,
            fileName: 'SMP-202612-008.pdf',
            byteSize: 245760,
            sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
            attachmentUrl: 'http://phishing-bucket.example.org/SMP-202612-008.pdf',
          }),
          { status: 200 },
        ),
      )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: false,
      initialSnapshot: SAMPLE_SNAPSHOT,
    })

    const sampleSection = mustQuery<HTMLElement>(host, 'section[data-section="issued-sample-preview"]')
    const inspectBtns = sampleSection.querySelectorAll<HTMLButtonElement>('button[data-action="inspect-issued-sample"]')

    // 验证场景 A（attachmentStatus: 'blocked'）
    await act(async () => inspectBtns[1]?.click())
    await flushUi()
    expect(sampleSection.getAttribute('data-sample-state')).toBe('blocked')
    const blockedPanelA = mustQuery<HTMLElement>(sampleSection, '[data-sample-blocked-panel][role="alert"]')
    expect(blockedPanelA.textContent).toContain('附件未通过安全校验，已拦截展示与下载')
    expect(host.querySelectorAll('a[download]')).toHaveLength(0)
    expect(host.innerHTML).not.toContain('untrusted-origin.example.net')

    // 验证场景 B（ready 状态但非受信 HTTP 外部域名 -> 前端白名单守卫强制降级为 blocked）
    await act(async () => inspectBtns[0]?.click())
    await flushUi()
    expect(sampleSection.getAttribute('data-sample-state')).toBe('blocked')
    const blockedPanelB = mustQuery<HTMLElement>(sampleSection, '[data-sample-blocked-panel][role="alert"]')
    expect(blockedPanelB.textContent).toContain('附件未通过安全校验，已拦截展示与下载')
    expect(host.querySelectorAll('a[download]')).toHaveLength(0)
    expect(host.innerHTML).not.toContain('phishing-bucket.example.org')
  })

  it('⑩ 403 只读角色门禁拦截写操作 + 提交失败保留草稿（含 sessionStorage）可重试成功', async () => {
    // A. GET 返回 403 只读权限门禁
    const fetchReadonly = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 }))
    vi.stubGlobal('fetch', fetchReadonly)

    await mountWorkbench({
      locale: 'zh-CN',
      autoFetch: true,
    })

    expect(host.querySelector('[data-role-gate="readonly"]')).not.toBeNull()
    const refundBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-refund-dialog"]')
    if (refundBtn) expect(refundBtn.disabled).toBe(true)

    // B. 提交失败（500）完整保留开票草稿并写入 sessionStorage，随后重试成功
    const fetchRetry = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'UPSTREAM_TIMEOUT' }), { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'invoice_pending',
            registrationNo: 'INV-REG-20261217-099',
            submittedAt: '2026-12-17 11:00 UTC',
          }),
          { status: 201 },
        ),
      )
    vi.stubGlobal('fetch', fetchRetry)

    await mountWorkbench({
      locale: 'zh-CN',
      scopeKey: 'SCP-RETRY01',
      autoFetch: false,
      initialSnapshot: SAMPLE_SNAPSHOT,
    })

    const invoiceSection = mustQuery<HTMLElement>(host, 'section[data-section="invoice-application"]')
    const taxIdInput = mustQuery<HTMLInputElement>(invoiceSection, 'input[name="taxId"]')
    const titleInput = mustQuery<HTMLInputElement>(invoiceSection, 'input[name="invoiceTitle"]')
    const rangeInput = mustQuery<HTMLInputElement>(invoiceSection, 'input[name="amountRangeNote"]')
    const submitBtn = mustQuery<HTMLButtonElement>(invoiceSection, 'button[data-action="submit-invoice-application"]')

    await act(async () => {
      setInputValue(taxIdInput, '91310000MA1FL9912X')
      setInputValue(titleInput, '上海海川跨境贸易有限公司')
      setInputValue(rangeInput, '2026-12 已结算消耗人民币 800.00 至 1,500.00 元')
    })

    // 第一次点击 -> 500 失败：不切入 invoice_pending，显示 role="alert"，表单草稿与 sessionStorage 均完好保留
    await act(async () => submitBtn.click())
    await flushUi()
    expect(invoiceSection.getAttribute('data-invoice-state')).toBe('form')
    expect(invoiceSection.querySelector('[data-invoice-submit-error][role="alert"]')).not.toBeNull()
    expect(taxIdInput.value).toBe('91310000MA1FL9912X')
    expect(titleInput.value).toBe('上海海川跨境贸易有限公司')
    expect(window.sessionStorage.getItem('adm-wallet-refund-invoice-draft:SCP-RETRY01')).toContain('91310000MA1FL9912X')

    // 第二次点击直接重试 -> 201 成功进入 invoice_pending
    await act(async () => submitBtn.click())
    await flushUi()
    expect(invoiceSection.getAttribute('data-invoice-state')).toBe('invoice_pending')
    expect(invoiceSection.textContent).toContain('INV-REG-20261217-099')
  })

  it('⑪ 英文（en）全状态零中文残留、1440/390 双视口防横向溢出契约与全交互控件 min-h-11（>=44px）', async () => {
    const enSnapshot: ServerWorkbenchSnapshotInput = {
      serviceConnected: true,
      canManageWallet: true,
      refundQuote: {
        refundableTopupDisplay: 'USD 420.00',
        channelFeeDeductionDisplay: 'USD 4.20',
        nonRefundableGrantDisplay: 'USD 50.00',
        estimatedNetRefundDisplay: 'USD 415.80',
        originalChannelDisplay: 'Corporate Wire Account (ending 6619)',
        canSubmitRefund: true,
        feeBreakdown: [{ label: 'Settlement gateway fee', amountDisplay: 'USD 4.20', note: 'Assessed by payment processor' }],
        nonRefundableItems: [{ label: 'Promotional trial credit', amountDisplay: 'USD 50.00', reason: 'Non-cash promotional grant' }],
      },
      usageItems: [
        {
          id: '550e8400-e29b-41d4-a716-446655440099',
          title: 'Multilingual Catalog Batch #18',
          serviceModule: 'Catalog Localization',
          occurredAt: '2026-12-16 14:22 UTC',
          quantityDisplay: '48,200 Tokens',
          billedAmountDisplay: 'USD 6.40',
          status: 'settled',
        },
      ],
      issuedSamples: [
        {
          id: '880e8400-e29b-41d4-a716-446655440066',
          sampleNo: 'SMP-202611-003',
          issuedAt: '2026-11-28 16:05 UTC',
          invoiceTitle: 'Horizon Precision Manufacturing Ltd.',
          faceAmountDisplay: 'USD 160.00',
          attachmentStatus: 'blocked',
        },
      ],
    }

    const fetchSpy = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: '880e8400-e29b-41d4-a716-446655440066',
          sampleNo: 'SMP-202611-003',
          issuedAt: '2026-11-28 16:05 UTC',
          invoiceTitle: 'Horizon Precision Manufacturing Ltd.',
          faceAmountDisplay: 'USD 160.00',
          attachmentStatus: 'blocked',
          attachmentUrl: 'https://untrusted.example.org/bad.pdf',
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchSpy)

    await mountWorkbench({
      locale: 'en',
      autoFetch: false,
      initialSnapshot: enSnapshot,
    })

    const wb = mustQuery<HTMLElement>(host, '[data-workbench="wallet-refund-invoice-sample"]')
    expect(wb.className).toContain('min-w-0')

    // 触发样票 blocked 面板 + 打开退款二次确认 <dialog>，全面验证英文态零中文字符与全部交互控件 >=44px
    const inspectBtn = mustQuery<HTMLButtonElement>(wb, 'button[data-action="inspect-issued-sample"]')
    await act(async () => inspectBtn.click())
    await flushUi()

    const openDialogBtn = mustQuery<HTMLButtonElement>(wb, 'button[data-action="open-refund-dialog"]')
    await act(async () => openDialogBtn.click())
    await flushUi()

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent ?? '').not.toMatch(TAX_RATE_PERCENT_RE)
    expect(host.querySelectorAll('a[download]')).toHaveLength(0)

    const interactiveEls = host.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')
    expect(interactiveEls.length).toBeGreaterThan(10)
    for (const el of interactiveEls) {
      const cls = el.className
      const has44pxHeight = cls.includes('min-h-11') || cls.includes('min-h-24') || cls.includes('size-11')
      expect(has44pxHeight, `控件 <${el.tagName.toLowerCase()}> 缺少 >=44px 触控类 (class="${cls}")`).toBe(true)
    }
  })
})
