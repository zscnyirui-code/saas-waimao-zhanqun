// @vitest-environment happy-dom
// ADM-PAYMENTS-LIST-DRAWER-UI（UI-DX-14 / P0）独立验收测试（J2-03 测试先行）：
// 1. 独占路径边界（apps/admin/src/app/payments/**、apps/admin/src/components/sales/payment-*）文件完备、Tokens v2 零硬编码色值、双语词典键集对称且零内部代号；
// 2. 直连 GET /api/payment-requests 加载态（aria-busy）、失败态（role="alert" 零堆栈/凭据泄露 + min-h-11 重试）与空数据态三态闭环；
// 3. 诚实展示 PSP_SANDBOX（测试回执非真实资金）、OFFLINE_MANUAL（线下电汇水单/外部链接人工核销）与 PSP_LIVE，BigInt 精确金额且绝不伪造生产入账总额或假汇率；
// 4. 按后端真实状态（ALL / PENDING / PROCESSING / SUCCEEDED / EXPIRED / FAILED / DISPUTED / REFUNDED）筛选及空筛选一键重置；
// 5. 新建收款单提交 POST /api/payment-requests 后自动触发 GET /api/payment-requests 刷新列表；
// 6. 点击行或操作按钮打开无障碍详情抽屉（role="dialog"、实时状态核验 GET /api/payment-requests/[id]/status、Esc/关闭按钮精准归焦、交互触控目标 min-h-11 >=44px、中英双语切换同屏零混排）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, type ComponentType, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')

interface PaymentRequestViewItem {
  readonly id: string
  readonly quoteId: string
  readonly quoteNumber: string | null
  readonly milestoneSeq: number
  readonly milestoneKind: string
  readonly label: string
  readonly method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly provider: string | null
  readonly status: string
  readonly currency: string
  readonly amountMinor: string
  readonly livemode: boolean | null
  readonly settlementEnvironment: string
  readonly expiresAtIso: string
}

interface QuoteOptionItem {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  readonly currency: string
  readonly totalMinor: string
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly validUntilIso: string | null
  readonly lineCount: number
  readonly hasIssuedVersion: boolean
}

interface PaymentChannelsSnapshot {
  readonly pspConnections: ReadonlyArray<{
    readonly id: string
    readonly provider: string
    readonly mode: string
    readonly credentialLast4: string | null
  }>
  readonly payoutAccounts: ReadonlyArray<{
    readonly id: string
    readonly label: string | null
    readonly bankName: string
    readonly currency: string
    readonly accountLast4: string
  }>
  readonly paymentLinks: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly url: string
  }>
  readonly enabledLinkDomains: readonly string[]
}

interface PaymentRequestsWorkbenchProps {
  locale: string
  initialSnapshot?: {
    readonly quotes?: readonly QuoteOptionItem[]
    readonly paymentRequests: readonly PaymentRequestViewItem[]
    readonly channels: PaymentChannelsSnapshot
  } | null
}

async function loadSrcModule<T>(relFromSrc: string): Promise<T> {
  const abs = resolve(ADMIN_SRC, relFromSrc)
  return (await import(/* @vite-ignore */ abs)) as T
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise<void>((done) => setTimeout(done, 0))
  })
}

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, nextValue: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : input instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, nextValue)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

const EMPTY_CHANNELS: PaymentChannelsSnapshot = {
  pspConnections: [],
  payoutAccounts: [],
  paymentLinks: [],
  enabledLinkDomains: ['buy.stripe.com'],
}

const SAMPLE_PAYMENT_REQUESTS: readonly PaymentRequestViewItem[] = [
  {
    id: '2e000000-0000-4000-8000-000000000101',
    quoteId: '2d000000-0000-4000-8000-000000000001',
    quoteNumber: 'QT-2026-0101',
    milestoneSeq: 1,
    milestoneKind: 'DEPOSIT',
    label: '30% Order Deposit',
    method: 'PSP',
    provider: 'PAYPAL',
    status: 'SUCCEEDED',
    currency: 'USD',
    amountMinor: '2220000',
    livemode: false,
    settlementEnvironment: 'PSP_SANDBOX',
    expiresAtIso: '2026-12-25T00:00:00.000Z',
  },
  {
    id: '2e000000-0000-4000-8000-000000000102',
    quoteId: '2d000000-0000-4000-8000-000000000002',
    quoteNumber: 'QT-2026-0102',
    milestoneSeq: 2,
    milestoneKind: 'BALANCE',
    label: '70% Pre-shipment Wire',
    method: 'BANK_TRANSFER',
    provider: null,
    status: 'PROCESSING',
    currency: 'EUR',
    amountMinor: '580000',
    livemode: null,
    settlementEnvironment: 'OFFLINE_MANUAL',
    expiresAtIso: '2026-12-28T00:00:00.000Z',
  },
  {
    id: '2e000000-0000-4000-8000-000000000103',
    quoteId: '2d000000-0000-4000-8000-000000000003',
    quoteNumber: 'QT-2026-0103',
    milestoneSeq: 1,
    milestoneKind: 'SAMPLE_FEE',
    label: 'High-Precision Tooling Fee',
    method: 'PAYMENT_LINK',
    provider: null,
    status: 'PENDING',
    currency: 'USD',
    amountMinor: '9007199254740993',
    livemode: null,
    settlementEnvironment: 'OFFLINE_MANUAL',
    expiresAtIso: '2026-12-29T00:00:00.000Z',
  },
  {
    id: '2e000000-0000-4000-8000-000000000104',
    quoteId: '2d000000-0000-4000-8000-000000000004',
    quoteNumber: 'QT-2026-0104',
    milestoneSeq: 1,
    milestoneKind: 'CUSTOM',
    label: 'Expired Hosted Checkout',
    method: 'PSP',
    provider: 'AIRWALLEX',
    status: 'EXPIRED',
    currency: 'GBP',
    amountMinor: '125000',
    livemode: true,
    settlementEnvironment: 'PSP_LIVE',
    expiresAtIso: '2026-12-10T00:00:00.000Z',
  },
]

describe('ADM-PAYMENTS-LIST-DRAWER-UI · 商户后台收款请求列表、状态筛选与无障碍详情抽屉', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('独占路径文件完备、遵守 Tokens v2 零硬编码色值、双语词典对称且英文零中文/零内部代号', async () => {
    const requiredFiles = [
      'app/payments/page.tsx',
      'app/payments/loading.tsx',
      'app/payments/error.tsx',
      'components/sales/payment-messages.ts',
      'components/sales/payment-model.ts',
      'components/sales/payment-status-badge.tsx',
      'components/sales/payment-detail-drawer.tsx',
      'components/sales/payment-create-dialog.tsx',
      'components/sales/payment-requests-workbench.tsx',
    ] as const

    for (const rel of requiredFiles) {
      const abs = resolve(ADMIN_SRC, rel)
      expect(existsSync(abs), `缺少文件 ${rel}`).toBe(true)
      const src = readFileSync(abs, 'utf8')
      expect(src, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    }

    const pageSrc = readFileSync(resolve(ADMIN_SRC, 'app/payments/page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')

    const errorSrc = readFileSync(resolve(ADMIN_SRC, 'app/payments/error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const msgMod = await loadSrcModule<{ PAYMENT_MESSAGES: { 'zh-CN': unknown; en: unknown } }>('components/sales/payment-messages.ts')
    const zhFlat = flattenStrings(msgMod.PAYMENT_MESSAGES['zh-CN'])
    const enFlat = flattenStrings(msgMod.PAYMENT_MESSAGES.en)
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `英文词条不应包含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `禁止泄露内部编号或调试字样：${k}`).not.toMatch(/\b(?:UI-DX-14|E3-02|E3-05|D04|D23|R3)\b|原型演示|本地预览模拟/i)
    }
  })

  it('三态闭环：直连 GET /api/payment-requests 加载骨架、失败态安全告警（零凭据泄露）与 >=44px 重试恢复至空态', async () => {
    const { PaymentRequestsWorkbench } = await loadSrcModule<{
      PaymentRequestsWorkbench: ComponentType<PaymentRequestsWorkbenchProps>
    }>('components/sales/payment-requests-workbench.tsx')

    let rejectFirst!: (reason?: unknown) => void
    let callCount = 0

    const fetchSpy = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      expect(url).toBe('/api/payment-requests')
      callCount += 1
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      if (callCount === 2) {
        return Promise.resolve(
          jsonResponse(
            {
              code: 'external_unavailable',
              error: 'external_unavailable',
              debugLeak: 'postgres://db_admin:super_secret@10.0.0.9:5432/prod',
            },
            503,
          ),
        )
      }
      return Promise.resolve(jsonResponse({ paymentRequests: [], channels: EMPTY_CHANNELS }))
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(h(PaymentRequestsWorkbench, { locale: 'zh-CN' }))
    })

    // 1) 加载中骨架态
    const loadingEl = host.querySelector<HTMLElement>('[data-payments-state="loading"]')
    expect(loadingEl).not.toBeNull()
    expect(loadingEl?.getAttribute('aria-busy')).toBe('true')

    // 2) 网络异常 -> 错误态 + 安全提示 + min-h-11 重试
    await act(async () => {
      rejectFirst(new Error('ECONNREFUSED postgres://secret:pass@internal-db:5432/waimao'))
    })
    await flushUi()

    expect(host.querySelector('[data-payments-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('ECONNREFUSED')

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-payments-action="retry"]')
    expect(retryBtn).not.toBeNull()
    expect(retryBtn?.className).toContain('min-h-11')

    // 3) 第二次返回 503 含敏感字段 -> 仍保持安全错误态且不泄露
    await act(async () => {
      retryBtn?.click()
    })
    await flushUi()
    expect(host.querySelector('[data-payments-state="error"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('super_secret')

    // 4) 第三次返回空数组 -> 诚实空状态
    const retryBtnAgain = host.querySelector<HTMLButtonElement>('button[data-payments-action="retry"]')
    await act(async () => {
      retryBtnAgain?.click()
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-payments-state="empty"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('列表诚实性与状态筛选：区分沙盒测试回执/线下水单人工核销/正式模式，BigInt 精确金额零假汇率，支持后端全状态筛选与空筛选重置', async () => {
    const { PaymentRequestsWorkbench } = await loadSrcModule<{
      PaymentRequestsWorkbench: ComponentType<PaymentRequestsWorkbenchProps>
    }>('components/sales/payment-requests-workbench.tsx')

    const fetchSpy = vi.fn(async () => jsonResponse({ paymentRequests: SAMPLE_PAYMENT_REQUESTS, channels: EMPTY_CHANNELS }))
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(h(PaymentRequestsWorkbench, { locale: 'zh-CN' }))
    })
    await flushUi()

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-payments-state="ready"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(4)

    // 诚实结算环境标识：PSP_SANDBOX、OFFLINE_MANUAL、PSP_LIVE 全部在场
    expect(host.querySelector('[data-payment-settlement-env="PSP_SANDBOX"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-payment-settlement-env="OFFLINE_MANUAL"]').length).toBeGreaterThanOrEqual(2)
    expect(host.querySelector('[data-payment-settlement-env="PSP_LIVE"]')).not.toBeNull()

    // 超出 Number.MAX_SAFE_INTEGER 的 bigint 金额（9007199254740993 美分 = 90,071,992,547,409.93）精确无损，且原币种呈现零假汇率折算
    const tableText = host.textContent ?? ''
    expect(tableText).toContain('90,071,992,547,409.93')
    expect(tableText).toContain('USD 22,200.00')
    expect(tableText).toContain('EUR 5,800.00')
    expect(tableText).toContain('GBP 1,250.00')

    // 状态筛选按钮全部具备 min-h-11 >=44px 触控目标
    const filterKeys = ['ALL', 'PENDING', 'PROCESSING', 'SUCCEEDED', 'EXPIRED', 'FAILED', 'DISPUTED', 'REFUNDED'] as const
    for (const key of filterKeys) {
      const btn = host.querySelector<HTMLButtonElement>(`button[data-status-filter="${key}"]`)
      expect(btn, `缺少状态筛选按钮 ${key}`).not.toBeNull()
      expect(btn?.className).toContain('min-h-11')
    }

    // 按 PENDING 筛选 -> 仅 QT-2026-0103
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-status-filter="PENDING"]')?.click()
    })
    expect(host.querySelector('button[data-status-filter="PENDING"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(1)
    expect(host.textContent).toContain('QT-2026-0103')

    // 按 PROCESSING（水单待核/处理中）筛选 -> 仅 QT-2026-0102
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-status-filter="PROCESSING"]')?.click()
    })
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(1)
    expect(host.textContent).toContain('QT-2026-0102')

    // 按 SUCCEEDED 筛选 -> 仅 QT-2026-0101（且依然携带 PSP_SANDBOX 测试回执警示）
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-status-filter="SUCCEEDED"]')?.click()
    })
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(1)
    expect(host.textContent).toContain('QT-2026-0101')
    expect(host.querySelector('[data-payment-settlement-env="PSP_SANDBOX"]')).not.toBeNull()

    // 按 EXPIRED 筛选 -> 仅 QT-2026-0104
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-status-filter="EXPIRED"]')?.click()
    })
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(1)
    expect(host.textContent).toContain('QT-2026-0104')

    // 按 DISPUTED 筛选（0 条命中）-> filter-empty + 一键重置回全部
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-status-filter="DISPUTED"]')?.click()
    })
    expect(host.querySelector('[data-payments-state="filter-empty"]')).not.toBeNull()
    const resetBtn = host.querySelector<HTMLButtonElement>('button[data-payments-action="reset-filters"]')
    expect(resetBtn).not.toBeNull()
    expect(resetBtn?.className).toContain('min-h-11')

    await act(async () => {
      resetBtn?.click()
    })
    expect(host.querySelector('button[data-status-filter="ALL"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(4)
  })

  it('创建后刷新闭环：在弹窗提交 POST /api/payment-requests 成功后自动调用 GET /api/payment-requests 刷新列表', async () => {
    const { PaymentRequestsWorkbench } = await loadSrcModule<{
      PaymentRequestsWorkbench: ComponentType<PaymentRequestsWorkbenchProps>
    }>('components/sales/payment-requests-workbench.tsx')

    const quoteId = '2d000000-0000-4000-8000-000000000088'
    const payoutId = '2c000000-0000-4000-8000-000000000077'
    const currentList: PaymentRequestViewItem[] = [SAMPLE_PAYMENT_REQUESTS[0] as PaymentRequestViewItem]
    const channelsWithBank: PaymentChannelsSnapshot = {
      pspConnections: [],
      payoutAccounts: [{ id: payoutId, label: 'HK USD Offshore', bankName: 'HSBC Hong Kong', currency: 'USD', accountLast4: '8821' }],
      paymentLinks: [],
      enabledLinkDomains: ['buy.stripe.com'],
    }
    const issuedQuote: QuoteOptionItem = {
      id: quoteId,
      kind: 'QUOTE',
      status: 'SENT',
      number: 'QT-2026-0088',
      currency: 'USD',
      totalMinor: '360000',
      incoterm: 'FOB',
      incotermPlace: 'Ningbo',
      paymentTerms: '100% T/T before shipment',
      leadTime: '14 days',
      validUntilIso: '2026-12-30T00:00:00.000Z',
      lineCount: 2,
      hasIssuedVersion: true,
    }

    const captured: { payload: Record<string, unknown> | null } = { payload: null }
    let getListCalls = 0

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/payment-requests' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        captured.payload = body
        const created: PaymentRequestViewItem = {
          id: '2e000000-0000-4000-8000-000000000188',
          quoteId: String(body.quoteId),
          quoteNumber: 'QT-2026-0088',
          milestoneSeq: Number(body.milestoneSeq ?? 1),
          milestoneKind: 'DEPOSIT',
          label: '100% Wire Settlement',
          method: 'BANK_TRANSFER',
          provider: null,
          status: 'PENDING',
          currency: 'USD',
          amountMinor: '360000',
          livemode: null,
          settlementEnvironment: 'OFFLINE_MANUAL',
          expiresAtIso: String(body.expiresAt),
        }
        currentList.unshift(created)
        return jsonResponse({ paymentRequest: created }, 201)
      }

      if (url === '/api/payment-requests' && method === 'GET') {
        getListCalls += 1
        return jsonResponse({ paymentRequests: currentList, channels: channelsWithBank })
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(
        h(PaymentRequestsWorkbench, {
          locale: 'zh-CN',
          initialSnapshot: {
            quotes: [issuedQuote],
            paymentRequests: [SAMPLE_PAYMENT_REQUESTS[0] as PaymentRequestViewItem],
            channels: channelsWithBank,
          },
        }),
      )
    })

    // SSR 快照直接首屏呈现，不重复请求
    expect(getListCalls).toBe(0)
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(1)

    const openCreateBtn = host.querySelector<HTMLButtonElement>('button[data-payments-action="open-create"]')
    expect(openCreateBtn).not.toBeNull()
    expect(openCreateBtn?.className).toContain('min-h-11')

    await act(async () => {
      openCreateBtn?.click()
    })
    await flushUi()

    const createDialog = document.body.querySelector<HTMLDialogElement>('dialog[open]')
    expect(createDialog).not.toBeNull()

    const bankRadio = document.body.querySelector<HTMLInputElement>('input[name="paymentMethod"][value="BANK_TRANSFER"]')
    expect(bankRadio).not.toBeNull()
    await act(async () => {
      bankRadio?.click()
    })

    const refInput = document.body.querySelector<HTMLInputElement>('input[name="transferReference"]')
    if (refInput) {
      await act(async () => {
        setNativeInputValue(refInput, 'BT-2026121588')
      })
    }

    const submitCreateBtn = document.body.querySelector<HTMLButtonElement>('button[data-payments-action="submit-create"]')
    expect(submitCreateBtn).not.toBeNull()
    expect(submitCreateBtn?.className).toContain('min-h-11')

    await act(async () => {
      submitCreateBtn?.click()
    })
    await flushUi()

    expect(captured.payload).not.toBeNull()
    expect(captured.payload?.quoteId).toBe(quoteId)
    expect(captured.payload?.method).toBe('BANK_TRANSFER')
    expect(String(captured.payload?.idempotencyKey ?? '')).toMatch(/^[A-Za-z0-9_.:-]{16,128}$/)
    expect(getListCalls).toBe(1)
    expect(host.querySelectorAll('[data-payment-row-id]')).toHaveLength(2)
    expect(host.textContent).toContain('QT-2026-0088')
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s · 无障碍详情抽屉：点击行打开 role="dialog"、实时核验状态、Esc/关闭按钮精准归焦、min-h-11 触控目标与双语同屏零混排',
    async (locale) => {
      const { PaymentRequestsWorkbench } = await loadSrcModule<{
        PaymentRequestsWorkbench: ComponentType<PaymentRequestsWorkbenchProps>
      }>('components/sales/payment-requests-workbench.tsx')

      const targetFirst = SAMPLE_PAYMENT_REQUESTS[0] as PaymentRequestViewItem
      const targetSecond = SAMPLE_PAYMENT_REQUESTS[1] as PaymentRequestViewItem

      const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        if (url === `/api/payment-requests/${targetFirst.id}/status`) {
          return jsonResponse({
            paymentRequest: {
              id: targetFirst.id,
              milestoneSequence: targetFirst.milestoneSeq,
              milestoneKind: targetFirst.milestoneKind,
              method: targetFirst.method,
              status: 'SUCCEEDED',
              currency: targetFirst.currency,
              amountMinor: targetFirst.amountMinor,
              livemode: false,
              expiresAt: targetFirst.expiresAtIso,
              statusChangedAt: '2026-12-15T08:30:00.000Z',
            },
          })
        }
        throw new Error(`Unexpected fetch: ${url}`)
      })
      vi.stubGlobal('fetch', fetchSpy)

      await act(async () => {
        root.render(
          h(PaymentRequestsWorkbench, {
            locale,
            initialSnapshot: {
              quotes: [],
              paymentRequests: SAMPLE_PAYMENT_REQUESTS,
              channels: EMPTY_CHANNELS,
            },
          }),
        )
      })

      if (locale === 'en') {
        expect(document.body.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 1) 聚焦并点击第一行触发按钮打开抽屉
      const openerFirst = host.querySelector<HTMLButtonElement>(`button[data-payment-open-id="${targetFirst.id}"]`)
      expect(openerFirst).not.toBeNull()
      expect(openerFirst?.className).toContain('min-h-11')
      openerFirst?.focus()
      expect(document.activeElement).toBe(openerFirst)

      await act(async () => {
        openerFirst?.click()
      })
      await flushUi()

      const drawer = document.body.querySelector<HTMLElement>('[role="dialog"][data-payment-detail-drawer]')
      expect(drawer).not.toBeNull()
      if (!drawer) return

      // 无障碍命名与初始焦点落入抽屉内部
      const labelledBy = drawer.getAttribute('aria-labelledby')
      const describedBy = drawer.getAttribute('aria-describedby')
      expect(labelledBy).toBeTruthy()
      expect(describedBy).toBeTruthy()
      expect(document.getElementById(labelledBy ?? '')?.textContent?.trim()).toBeTruthy()
      expect(document.getElementById(describedBy ?? '')?.textContent?.trim()).toBeTruthy()
      expect(drawer.contains(document.activeElement)).toBe(true)

      // 抽屉内诚实披露沙盒测试环境，且所有按钮与链接均满足 min-h-11 >=44px
      expect(drawer.querySelector('[data-payment-drawer-honesty="PSP_SANDBOX"]')).not.toBeNull()
      for (const control of Array.from(drawer.querySelectorAll<HTMLElement>('button, a[href]'))) {
        expect(control.className, `抽屉交互控件缺少 min-h-11: ${control.outerHTML}`).toContain('min-h-11')
      }

      // 抽屉内点击核验实时状态 -> 调用 GET /api/payment-requests/[id]/status 并呈现 UTC 状态变更时刻
      const verifyBtn = drawer.querySelector<HTMLButtonElement>('button[data-payment-action="verify-status"]')
      expect(verifyBtn).not.toBeNull()
      await act(async () => {
        verifyBtn?.click()
      })
      await flushUi()
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(drawer.textContent).toContain('2026-12-15 08:30 UTC')

      // 同屏双语零混排断言
      if (locale === 'en') {
        expect(document.body.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      } else {
        expect(drawer.textContent ?? '').not.toContain('PSP Sandbox Receipt (No Live Funds)')
        expect(drawer.textContent ?? '').not.toContain('Verify live status')
      }

      // 按 Escape 键盘关闭 -> 抽屉卸载且焦点精准归还第一行触发按钮
      const focusedInside = document.activeElement ?? drawer
      await act(async () => {
        focusedInside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      await flushUi()

      expect(document.body.querySelector('[role="dialog"][data-payment-detail-drawer]')).toBeNull()
      expect(document.activeElement).toBe(openerFirst)

      // 2) 点击第二行（线下电汇水单待核）并通过右上角关闭按钮关闭 -> 焦点精准归还第二行触发按钮
      const rowSecond = host.querySelector<HTMLElement>(`tr[data-payment-row-id="${targetSecond.id}"]`)
      const openerSecond = host.querySelector<HTMLButtonElement>(`button[data-payment-open-id="${targetSecond.id}"]`)
      expect(rowSecond).not.toBeNull()
      expect(openerSecond).not.toBeNull()

      await act(async () => {
        rowSecond?.click()
      })
      await flushUi()

      const drawerSecond = document.body.querySelector<HTMLElement>('[role="dialog"][data-payment-detail-drawer]')
      expect(drawerSecond).not.toBeNull()
      expect(drawerSecond?.querySelector('[data-payment-drawer-honesty="OFFLINE_MANUAL"]')).not.toBeNull()

      const closeIconBtn = drawerSecond?.querySelector<HTMLButtonElement>('button[data-payment-action="close-drawer-icon"]')
      expect(closeIconBtn).not.toBeNull()
      await act(async () => {
        closeIconBtn?.click()
      })
      await flushUi()

      expect(document.body.querySelector('[role="dialog"][data-payment-detail-drawer]')).toBeNull()
      expect(document.activeElement).toBe(openerSecond)
    },
  )

  it('动态切换 locale（zh-CN <-> en）时列表与已打开抽屉实时整屏切换语言且零双语并排残留', async () => {
    const { PaymentRequestsWorkbench } = await loadSrcModule<{
      PaymentRequestsWorkbench: ComponentType<PaymentRequestsWorkbenchProps>
    }>('components/sales/payment-requests-workbench.tsx')

    const target = SAMPLE_PAYMENT_REQUESTS[1] as PaymentRequestViewItem
    await act(async () => {
      root.render(
        h(PaymentRequestsWorkbench, {
          locale: 'zh-CN',
          initialSnapshot: {
            quotes: [],
            paymentRequests: [target],
            channels: EMPTY_CHANNELS,
          },
        }),
      )
    })

    await act(async () => {
      host.querySelector<HTMLButtonElement>(`button[data-payment-open-id="${target.id}"]`)?.click()
    })
    await flushUi()

    expect(document.body.textContent ?? '').toMatch(/[\u4e00-\u9fff]/)

    // 切换为英文
    await act(async () => {
      root.render(
        h(PaymentRequestsWorkbench, {
          locale: 'en',
          initialSnapshot: {
            quotes: [],
            paymentRequests: [target],
            channels: EMPTY_CHANNELS,
          },
        }),
      )
    })
    await flushUi()

    expect(document.body.querySelector('[role="dialog"][data-payment-detail-drawer]')).not.toBeNull()
    expect(document.body.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
