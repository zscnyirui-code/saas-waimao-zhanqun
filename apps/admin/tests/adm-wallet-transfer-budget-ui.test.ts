// @vitest-environment happy-dom
// ADM-WALLET-TRANSFER-BUDGET-UI（UI-DX-01 + UI-DX-02 / P1 · J2-03 测试先行与一次锁定）：
// 1. 独占路径文件完整性、Tokens v2 零硬编码 hex / 非语义色板、全交互控件 min-h-11（>=44px）、防横向溢出、中英双语零混排且零内部代号泄漏，
//    以及 ops-wallet-workbench.tsx 到 /wallet/transfer 的无缝导航集成；
// 2. 整数分金额精确换算（防 IEEE-754 浮点误差）与 <= 0 / 非数字 / 超两位小数非法金额拦截；
// 3. 线下对公转账水单凭证预检（未配置收款专户诚实提示、PDF/JPG/PNG <=10MB 校验、幂等提报回执、核销前余额严格保持不变、在线支付诚实提示待通道开通）；
// 4. 月度预算上限（整数分）、80% 预警阈值与 100% AI/第三方按量任务硬冻结守卫（明确承诺绝不影响买家站正常访问与免费接收询盘）；
// 5. 单次超额临时授权原生 <dialog> 二次确认闭环（未确认 / Esc / 取消 / 额度或说明缺失一律零放行，确认后仅放行单次批次且不篡改月度预算上限）；
// 6. 自动充值在外部扣款通道未开通时诚实禁用并通过 aria-describedby 关联可见原因说明 + 透明按量计费价目表（免费基线项 vs 按量计费待公布项，零虚构费率）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'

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
const TRANSFER_DIR = resolve(HERE, '../src/app/wallet/transfer')
const WORKBENCH_FILE = resolve(HERE, '../src/components/desktop/ops-wallet-workbench.tsx')

interface TransferSlipFileCandidate {
  readonly name: string
  readonly size: number
  readonly type: string
}

interface TransferSlipReceipt {
  readonly receiptId: string
  readonly remittanceRef: string
  readonly normalizedRef: string
  readonly amountCents: number
  readonly payerAccountName: string
  readonly fileName: string
  readonly fileSize: number
  readonly fileType: string
  readonly submittedAt: string
  readonly verificationState: 'PENDING_FINANCE_REVIEW'
}

interface SingleOverrunGrant {
  readonly grantId: string
  readonly overrunLimitCents: number
  readonly reason: string
  readonly authorizedAt: string
  readonly scope: 'SINGLE_BATCH_ONLY'
}

interface WalletGovernancePanelProps {
  readonly locale: EnabledAdminLocale
  readonly initialBalanceCents?: number
  readonly initialSpentCents?: number
  readonly initialMonthlyCapCents?: number | null
  readonly initialBatchEstimateCents?: number | null
  readonly beneficiaryAccount?: {
    readonly accountName: string
    readonly bankName: string
    readonly accountNumberMasked: string
    readonly currency: 'CNY'
  } | null
  readonly onSubmitTransferSlip?: (receipt: TransferSlipReceipt) => void | Promise<void>
  readonly onSaveBudget?: (config: {
    readonly monthlyCapCents: number
    readonly warning80Enabled: boolean
    readonly freeze100Enabled: boolean
  }) => void | Promise<void>
  readonly onAuthorizeOverrun?: (grant: SingleOverrunGrant) => void | Promise<void>
}

interface WalletGovernancePanelModule {
  readonly WalletGovernancePanel: ComponentType<WalletGovernancePanelProps>
}

interface WalletTransferPageModule {
  readonly default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteBoundaryErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

interface WalletGovernanceModelModule {
  readonly TRANSFER_SLIP_MAX_BYTES: number
  readonly parseCnyYuanToCents: (raw: string) => { readonly ok: true; readonly cents: number } | { readonly ok: false; readonly code: string }
  readonly formatCentsToCny: (cents: number) => string
  readonly validateTransferSlipFile: (
    file: TransferSlipFileCandidate | null | undefined,
  ) => { readonly ok: true } | { readonly ok: false; readonly code: string }
  readonly resolveIdempotentSlipSubmission: (
    existing: readonly TransferSlipReceipt[],
    input: {
      readonly amountCents: number
      readonly payerAccountName: string
      readonly remittanceRef: string
      readonly file: TransferSlipFileCandidate
      readonly submittedAt: string
    },
  ) => {
    readonly status: 'pending_review' | 'duplicate'
    readonly receipt: TransferSlipReceipt
    readonly records: readonly TransferSlipReceipt[]
  }
  readonly evaluateMonthlyBudget: (input: {
    readonly monthlyCapCents: number | null
    readonly spentThisMonthCents: number
    readonly warning80Enabled: boolean
    readonly freeze100Enabled: boolean
  }) => {
    readonly status: 'UNCONFIGURED' | 'NORMAL' | 'WARNING_80' | 'FROZEN_100' | 'EXCEEDED_UNFROZEN'
    readonly warningThresholdCents: number | null
    readonly freezeThresholdCents: number | null
    readonly remainingCents: number | null
    readonly isWarningTriggered: boolean
    readonly isFrozen: boolean
  }
  readonly evaluateBatchOverrunGate: (input: {
    readonly monthlyCapCents: number | null
    readonly spentThisMonthCents: number
    readonly freeze100Enabled: boolean
    readonly batchEstimateCents: number
    readonly authorizedSingleOverrunCents: number
  }) => {
    readonly gateStatus: 'unconfigured' | 'within_budget' | 'blocked' | 'authorized_single'
    readonly overrunNeededCents: number
    readonly projectedTotalCents: number
  }
}

async function loadTransferModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(TRANSFER_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntl(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectFileOnInput(el: HTMLInputElement, file: File): void {
  Object.defineProperty(el, 'files', {
    value: [file],
    configurable: true,
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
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

describe('ADM-WALLET-TRANSFER-BUDGET-UI · 钱包转账水单凭证预检、月度预算冻结与单次超额授权闭环（UI-DX-01..02）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    sessionStorage.clear()
    localStorage.clear()
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: 'wallet-tenant-01', userId: 'wallet-owner-01' })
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

  async function mountPanel(props: WalletGovernancePanelProps) {
    activeLocale = props.locale
    const { WalletGovernancePanel } = await loadTransferModule<WalletGovernancePanelModule>('wallet-governance-panel.tsx')
    await act(async () => {
      root.render(withIntl(props.locale, h(WalletGovernancePanel, props)))
    })
    await flushUi()
  }

  async function mountTransferPage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const pageMod = await loadTransferModule<WalletTransferPageModule>('page.tsx')
    const pageEl = await pageMod.default()
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.type).toBe(AppShell)
    expect(pageEl.props.current).toBe('/wallet/transfer')
    const shell = await AppShell(pageEl.props)
    await act(async () => {
      root.render(withIntl(locale, shell))
    })
    await flushUi()
    return mustQuery<HTMLElement>(host, 'main#main')
  }

  it('① 路由文件完整性、Tokens v2 零硬编码色值、中英双语键集对称零内部代号泄漏与 ops-wallet-workbench 无缝跳转', async () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'wallet-governance-panel.tsx',
      'wallet-governance-model.ts',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(TRANSFER_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(TRANSFER_DIR, 'wallet-governance-model.ts'), 'utf8')
    expect(modelSrc).not.toContain("'use client'")
    expect(modelSrc).not.toContain('"use client"')

    const errorSrc = readFileSync(join(TRANSFER_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const entries = readdirSync(TRANSFER_DIR).filter((name) => /\.(ts|tsx|json)$/.test(name))
    for (const fileName of entries) {
      const content = readFileSync(join(TRANSFER_DIR, fileName), 'utf8')
      expect(content, `${fileName} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      if (fileName.endsWith('.ts') || fileName.endsWith('.tsx')) {
        expect(content, `${fileName} 禁止硬编码 rgb/hsl 或非语义 Tailwind 色板`).not.toMatch(
          /\b(?:rgb|rgba|hsl|hsla)\s*\(|\b(?:bg-black|text-white|slate-\d+|gray-\d+|red-\d+|amber-\d+|emerald-\d+|blue-\d+|indigo-\d+)\b/,
        )
      }
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(TRANSFER_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(TRANSFER_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakedInternalRe =
      /\b(?:B-007|B-010|B-005|UI-DX-01|UI-DX-02|ADM-WALLET-TRANSFER-BUDGET-UI|F06W|D17|D30|A5-\d+|OX01|DEMO-TR-\d+|R2|R3)\b|本地草稿演练|本地预览模拟|就绪（模拟）|不展示写死假数/
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `messages.zh-CN.json:${k}`).not.toBe('')
      expect(v, `messages.zh-CN.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `messages.en.json:${k}`).not.toBe('')
      expect(v, `messages.en.json:${k} 英文不得含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `messages.en.json:${k} 不得泄漏内部编号`).not.toMatch(leakedInternalRe)
    }

    // 验证 loading.tsx 与 error.tsx 边界行为
    const loadingMod = await loadTransferModule<{ default: ComponentType }>('loading.tsx')
    await act(async () => {
      root.render(withIntl('zh-CN', h(loadingMod.default)))
    })
    expect(host.querySelector('[data-route-state="loading"]')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()

    const errorMod = await loadTransferModule<{ default: ComponentType<RouteBoundaryErrorProps> }>('error.tsx')
    const resetSpy = vi.fn()
    await act(async () => {
      root.render(
        withIntl(
          'zh-CN',
          h(errorMod.default, {
            error: new Error('postgres://secret@db.internal/wallet'),
            reset: resetSpy,
          }),
        ),
      )
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    const retryBtn = mustQuery<HTMLButtonElement>(host, 'button[data-route-action="retry"]')
    expect(retryBtn.className).toContain('min-h-11')
    await act(async () => retryBtn.click())
    expect(resetSpy).toHaveBeenCalledTimes(1)

    // 验证 ops-wallet-workbench.tsx 零硬编码色值且无缝链接到 /wallet/transfer
    const workbenchSrc = readFileSync(WORKBENCH_FILE, 'utf8')
    expect(workbenchSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(workbenchSrc).toContain('/wallet/transfer')

    await act(async () => {
      root.render(withIntl('zh-CN', h(OpsWalletWorkbench, { locale: 'zh-CN' })))
    })
    const transferLink = host.querySelector<HTMLAnchorElement>('a[href="/wallet/transfer"]')
    expect(transferLink).not.toBeNull()
    expect(transferLink?.className).toContain('min-h-11')
  })

  it('② 纯领域模型：整数分精确换算（零浮点误差）、非法金额与水单文件拦截、80%/100% 预算阈值与幂等去重', async () => {
    const model = await loadTransferModule<WalletGovernanceModelModule>('wallet-governance-model.ts')
    expect(model.TRANSFER_SLIP_MAX_BYTES).toBe(10 * 1024 * 1024)

    // 整数分精确换算（19.99 * 100 在浮点中为 1998.9999999999998，必须精确得到 1999）
    expect(model.parseCnyYuanToCents('19.99')).toEqual({ ok: true, cents: 1999 })
    expect(model.parseCnyYuanToCents('0.01')).toEqual({ ok: true, cents: 1 })
    expect(model.parseCnyYuanToCents('12800.5')).toEqual({ ok: true, cents: 1280050 })
    expect(model.parseCnyYuanToCents(' 500 ')).toEqual({ ok: true, cents: 50000 })
    expect(model.formatCentsToCny(0)).toBe('¥ 0.00')
    expect(model.formatCentsToCny(1999)).toBe('¥ 19.99')
    expect(model.formatCentsToCny(1280050)).toBe('¥ 12,800.50')

    // 拒绝 <= 0、非数字、超两位小数、科学计数法
    for (const invalid of ['', '   ', '0', '0.00', '-1', '-19.99', '12.345', 'abc', '100abc', '1e4', 'NaN', '.5', '12.']) {
      expect(model.parseCnyYuanToCents(invalid).ok, `应拒绝非法金额: ${invalid}`).toBe(false)
    }

    // 附件类型与大小校验
    expect(model.validateTransferSlipFile(null).ok).toBe(false)
    expect(model.validateTransferSlipFile({ name: 'slip.pdf', size: 0, type: 'application/pdf' }).ok).toBe(false)
    expect(
      model.validateTransferSlipFile({
        name: 'oversize.pdf',
        size: 10 * 1024 * 1024 + 1,
        type: 'application/pdf',
      }),
    ).toEqual({ ok: false, code: 'FILE_TOO_LARGE' })
    expect(
      model.validateTransferSlipFile({
        name: 'malware.svg',
        size: 1024,
        type: 'image/svg+xml',
      }),
    ).toEqual({ ok: false, code: 'UNSUPPORTED_FILE_TYPE' })
    expect(
      model.validateTransferSlipFile({
        name: 'bank-receipt.png',
        size: 2 * 1024 * 1024,
        type: 'image/png',
      }).ok,
    ).toBe(true)

    // 80% 预警与 100% 冻结计算
    const warnEval = model.evaluateMonthlyBudget({
      monthlyCapCents: 100000,
      spentThisMonthCents: 80000,
      warning80Enabled: true,
      freeze100Enabled: true,
    })
    expect(warnEval.status).toBe('WARNING_80')
    expect(warnEval.warningThresholdCents).toBe(80000)
    expect(warnEval.remainingCents).toBe(20000)
    expect(warnEval.isWarningTriggered).toBe(true)
    expect(warnEval.isFrozen).toBe(false)

    const frozenEval = model.evaluateMonthlyBudget({
      monthlyCapCents: 100000,
      spentThisMonthCents: 100000,
      warning80Enabled: true,
      freeze100Enabled: true,
    })
    expect(frozenEval.status).toBe('FROZEN_100')
    expect(frozenEval.isFrozen).toBe(true)
    expect(frozenEval.remainingCents).toBe(0)

    // 幂等水单去重
    const first = model.resolveIdempotentSlipSubmission([], {
      amountCents: 50000,
      payerAccountName: '浙江海川进出口有限公司',
      remittanceRef: 'BOC-20261215-0089',
      file: { name: 'slip.pdf', size: 4096, type: 'application/pdf' },
      submittedAt: '2026-12-15T12:00:00Z',
    })
    expect(first.status).toBe('pending_review')
    expect(first.records).toHaveLength(1)

    const second = model.resolveIdempotentSlipSubmission(first.records, {
      amountCents: 50000,
      payerAccountName: '浙江海川进出口有限公司',
      remittanceRef: '  boc-20261215-0089 ',
      file: { name: 'slip-copy.pdf', size: 4096, type: 'application/pdf' },
      submittedAt: '2026-12-15T12:05:00Z',
    })
    expect(second.status).toBe('duplicate')
    expect(second.records).toHaveLength(1)
    expect(second.receipt.receiptId).toBe(first.receipt.receiptId)
  })

  it('③ 线下对公转账水单凭证提报：专户未下发诚实提示、非法金额/附件拦截、幂等回执且核销前余额绝不虚增', async () => {
    const onSubmitSlip = vi.fn()
    await mountPanel({
      locale: 'zh-CN',
      initialBalanceCents: 0,
      beneficiaryAccount: null,
      onSubmitTransferSlip: onSubmitSlip,
    })

    // 未配置平台收款账户时诚实标注“待平台财务下发专户信息”，在线支付诚实说明待支付通道开通
    const beneficiaryBox = mustQuery<HTMLElement>(host, '[data-section="beneficiary-account"]')
    expect(beneficiaryBox.textContent).toContain('待平台财务下发专户信息')
    const onlineStatusBox = mustQuery<HTMLElement>(host, '[data-section="online-payment-status"]')
    expect(onlineStatusBox.textContent).toContain('在线支付')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="balance"]').textContent).toContain('¥ 0.00')

    const amountInput = mustQuery<HTMLInputElement>(host, 'input[name="transferAmountYuan"]')
    const payerInput = mustQuery<HTMLInputElement>(host, 'input[name="payerAccountName"]')
    const refInput = mustQuery<HTMLInputElement>(host, 'input[name="remittanceRef"]')
    const fileInput = mustQuery<HTMLInputElement>(host, 'input[name="slipFile"]')
    const submitBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="submit-transfer-slip"]')
    expect(submitBtn.className).toContain('min-h-11')

    // 1) 提交 <= 0 金额 + 超 10MB 附件 -> 拦截，无回执，余额不变
    await act(async () => {
      setInputValue(amountInput, '0')
      setInputValue(payerInput, '义乌星航日用品有限公司')
      setInputValue(refInput, 'ICBC202612150001')
      selectFileOnInput(fileInput, new File([new Uint8Array(16)], 'huge.pdf', { type: 'application/pdf' }))
    })
    Object.defineProperty(fileInput.files?.[0], 'size', { value: 10 * 1024 * 1024 + 512 })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => {
      submitBtn.click()
    })
    await flushUi()

    expect(onSubmitSlip).not.toHaveBeenCalled()
    expect(host.querySelector('[data-section="transfer-receipt"]')).toBeNull()
    expect(amountInput.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()

    // 2) 提交非支持格式附件（.txt）-> 拦截
    await act(async () => {
      setInputValue(amountInput, '268.50')
      selectFileOnInput(fileInput, new File(['not-an-image'], 'note.txt', { type: 'text/plain' }))
    })
    await act(async () => {
      submitBtn.click()
    })
    await flushUi()
    expect(onSubmitSlip).not.toHaveBeenCalled()
    expect(host.querySelector('[data-section="transfer-receipt"]')).toBeNull()

    // 3) 修正为合法 PDF 水单并提交 -> 生成待财务人工核销回执，余额严格保持 ¥ 0.00！
    await act(async () => {
      selectFileOnInput(fileInput, new File(['%PDF-1.7'], 'bank-slip-1215.pdf', { type: 'application/pdf' }))
    })
    await act(async () => {
      submitBtn.click()
    })
    await flushUi()

    expect(onSubmitSlip).toHaveBeenCalledTimes(1)
    expect(onSubmitSlip.mock.calls[0]?.[0]?.amountCents).toBe(26850)
    const receiptCard = mustQuery<HTMLElement>(host, '[data-section="transfer-receipt"]')
    expect(receiptCard.getAttribute('data-receipt-status')).toBe('pending_review')
    expect(receiptCard.textContent).toContain('待财务人工核销入账')
    expect(receiptCard.textContent).toContain('核销前余额保持不变')
    expect(receiptCard.textContent).toContain('¥ 268.50')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="balance"]').textContent).toBe('¥ 0.00')

    // 4) 同一汇款流水号重复提交 -> 幂等返回 duplicate 状态，不重复触发新增入账回调，余额仍为 ¥ 0.00
    await act(async () => {
      setInputValue(amountInput, '268.50')
      setInputValue(payerInput, '义乌星航日用品有限公司')
      setInputValue(refInput, ' icbc202612150001 ')
      selectFileOnInput(fileInput, new File(['%PDF-1.7'], 'bank-slip-dup.pdf', { type: 'application/pdf' }))
    })
    await act(async () => {
      submitBtn.click()
    })
    await flushUi()

    expect(onSubmitSlip).toHaveBeenCalledTimes(1)
    expect(mustQuery<HTMLElement>(host, '[data-section="transfer-receipt"]').getAttribute('data-receipt-status')).toBe('duplicate')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="balance"]').textContent).toBe('¥ 0.00')
  })

  it('④ 月度预算 80% 预警 / 100% 自动冻结守卫与单次超额原生 <dialog> 二次确认闭环（未确认零放行）', async () => {
    const onSaveBudget = vi.fn()
    const onAuthorizeOverrun = vi.fn()

    await mountPanel({
      locale: 'zh-CN',
      initialBalanceCents: 50000,
      initialSpentCents: 8500,
      initialMonthlyCapCents: 10000,
      initialBatchEstimateCents: 3000,
      onSaveBudget,
      onAuthorizeOverrun,
    })

    // 明确承诺不影响买家站访问与免费接收询盘
    const safeguard = mustQuery<HTMLElement>(host, '[data-section="budget-safeguard-promise"]')
    expect(safeguard.textContent).toContain('仅暂停按量 AI 与第三方付费任务')
    expect(safeguard.textContent).toContain('不影响买家站正常访问与免费接收询盘')

    // 初始已用 ¥85.00 / 上限 ¥100.00 -> 处于 80% 预警态 WARNING_80
    expect(host.querySelector('[data-budget-status="WARNING_80"]')).not.toBeNull()

    // 预估批次 ¥30.00（85 + 30 = 115 > 100，超额 ¥15.00）-> 默认处于 blocked 拦截态（未确认零放行）
    expect(mustQuery<HTMLElement>(host, '[data-section="overrun-governance"]').querySelector('[data-gate-status="blocked"]')).not.toBeNull()

    const openDialogBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="open-overrun-dialog"]')
    expect(openDialogBtn.className).toContain('min-h-11')

    // 打开原生 <dialog>（无冗余 role="dialog" / aria-modal）
    await act(async () => {
      openDialogBtn.click()
    })
    await flushUi()

    const dialogEl = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-overrun-dialog')
    expect(dialogEl.open).toBe(true)
    expect(dialogEl.hasAttribute('role')).toBe(false)
    expect(dialogEl.hasAttribute('aria-modal')).toBe(false)
    expect(dialogEl.getAttribute('aria-labelledby')).toBeTruthy()

    // 1) 未填写直接点确认 -> 校验报错，拒绝放行
    const confirmBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="confirm-overrun"]')
    const cancelBtn = mustQuery<HTMLButtonElement>(dialogEl, 'button[data-action="cancel-overrun"]')
    expect(confirmBtn.className).toContain('min-h-11')
    expect(cancelBtn.className).toContain('min-h-11')

    await act(async () => {
      confirmBtn.click()
    })
    await flushUi()
    expect(onAuthorizeOverrun).not.toHaveBeenCalled()
    expect(dialogEl.open).toBe(true)
    expect(host.querySelector('[data-gate-status="blocked"]')).not.toBeNull()

    // 2) 点击取消关闭弹窗 -> 仍为零放行
    await act(async () => {
      cancelBtn.click()
    })
    await flushUi()
    expect(dialogEl.open).toBe(false)
    expect(onAuthorizeOverrun).not.toHaveBeenCalled()
    expect(host.querySelector('[data-gate-status="blocked"]')).not.toBeNull()

    // 3) 重新打开 <dialog>，填写足够单次超额额度（¥20.00 >= 所需 ¥15.00）与授权说明并确认 -> 单次放行成功
    await act(async () => {
      openDialogBtn.click()
    })
    await flushUi()
    expect(dialogEl.open).toBe(true)

    const overrunLimitInput = mustQuery<HTMLInputElement>(dialogEl, 'input[name="overrunLimitYuan"]')
    const overrunReasonInput = mustQuery<HTMLTextAreaElement>(dialogEl, 'textarea[name="overrunReason"]')
    await act(async () => {
      setInputValue(overrunLimitInput, '20.00')
      setInputValue(overrunReasonInput, '秋季广交会新品多语目录紧急翻译批次临时放行')
    })
    await act(async () => {
      confirmBtn.click()
    })
    await flushUi()

    expect(dialogEl.open).toBe(false)
    expect(onAuthorizeOverrun).toHaveBeenCalledTimes(1)
    expect(onAuthorizeOverrun.mock.calls[0]?.[0]).toMatchObject({
      overrunLimitCents: 2000,
      scope: 'SINGLE_BATCH_ONLY',
    })
    expect(host.querySelector('[data-gate-status="authorized_single"]')).not.toBeNull()

    // 4) 将月度预算下调至 ¥80.00（已用 ¥85.00 >= ¥80.00）-> 立即触发 100% 硬冻结 FROZEN_100
    const capInput = mustQuery<HTMLInputElement>(host, 'input[name="monthlyCapYuan"]')
    const saveBudgetBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="save-budget"]')
    await act(async () => {
      setInputValue(capInput, '80')
    })
    await act(async () => {
      saveBudgetBtn.click()
    })
    await flushUi()

    expect(onSaveBudget).toHaveBeenCalledWith({
      monthlyCapCents: 8000,
      warning80Enabled: true,
      freeze100Enabled: true,
    })
    expect(host.querySelector('[data-budget-status="FROZEN_100"]')).not.toBeNull()
  })

  it('⑤ 自动充值诚实禁用与 aria-describedby、透明按量计费价目表（零假费率）、会话守卫与英文零中文混排', async () => {
    // 1) 未登录访问 /wallet/transfer 拒绝渲染并抛出登录重定向
    requireSessionMock.mockRejectedValueOnce(Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/login;307;' }))
    const pageMod = await loadTransferModule<WalletTransferPageModule>('page.tsx')
    await expect(pageMod.default()).rejects.toMatchObject({ digest: expect.stringContaining('/login') })

    // 2) 已登录英文完整页面渲染：零中文字符残留、全部按钮与输入框具备 min-h-11
    requireSessionMock.mockReset().mockResolvedValue({ tenantId: 'wallet-tenant-en', userId: 'wallet-owner-en' })
    const mainEn = await mountTransferPage('en')
    expect(mainEn.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mainEn.querySelector('a[href="/wallet"]')).not.toBeNull()

    // 自动充值开关禁用且通过 aria-describedby 指向可见原因说明
    const autoTopupSwitch = mustQuery<HTMLButtonElement>(mainEn, 'button[role="switch"][data-control="auto-topup-switch"]')
    expect(autoTopupSwitch.disabled).toBe(true)
    const describedById = autoTopupSwitch.getAttribute('aria-describedby')
    expect(describedById).toBeTruthy()
    const reasonEl = describedById
      ?.split(/\s+/)
      .map((id) => document.getElementById(id))
      .find((el) => el !== null)
    expect(reasonEl).toBeTruthy()
    expect(reasonEl?.textContent?.trim().length).toBeGreaterThan(15)

    // 透明价目表：免费基线项 vs 按量计费项（待公布，零编造假费率）
    const freeTier = mustQuery<HTMLElement>(mainEn, '[data-pricing-tier="free-baseline"]')
    const meteredTier = mustQuery<HTMLElement>(mainEn, '[data-pricing-tier="metered-items"]')
    expect(freeTier.textContent).toMatch(/SSL/i)
    expect(meteredTier.textContent).toMatch(/Pending announcement/i)
    // 按量计费区绝不编造类似 ¥ 0.02 / $0.05 等假单价数字
    expect(meteredTier.textContent).not.toMatch(/[¥$€]\s*\d+(?:\.\d+)?/)

    // 页面内全部 button / input / textarea 交互控件满足 >=44px（min-h-11）
    const controls = Array.from(mainEn.querySelectorAll<HTMLElement>('button, input:not([type="hidden"]), textarea'))
    expect(controls.length).toBeGreaterThanOrEqual(8)
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toBe(true)
    }

    // 3) 中文态透明价目表同时包含 5 项免费基线与按量待公布项
    await mountPanel({ locale: 'zh-CN' })
    const zhFree = mustQuery<HTMLElement>(host, '[data-pricing-tier="free-baseline"]')
    for (const item of ['建站', '托管', 'SSL', '收询盘', '基础统计']) {
      expect(zhFree.textContent).toContain(item)
    }
    const zhMetered = mustQuery<HTMLElement>(host, '[data-pricing-tier="metered-items"]')
    expect(zhMetered.textContent).toContain('模型翻译')
    expect(zhMetered.textContent).toContain('第三方核验')
    expect(zhMetered.textContent).toContain('待公布')
    expect(zhMetered.textContent).not.toMatch(/[¥$€]\s*\d+(?:\.\d+)?/)
  })
})
