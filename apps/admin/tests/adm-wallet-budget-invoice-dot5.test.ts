// @vitest-environment happy-dom
// ADM-WALLET-BUDGET-INVOICE · Dot5 独立复核自愈合成锁测（J2-03 先红后锁）：
// 1. 严格分离“支付服务商暂时不可用（providerUnavailable / 503）”与“自动充值策略已停用（enabled=false）”及“平台未接入支付机构（pspConnected=false）”：
//    自动充值已启用（enabled=true）→ 提交保存（如尝试关闭或调整阈值）收到 503 → 绝不将已启用策略覆写为已关闭，
//    界面与弹层仍清晰标记“最后一次服务端确认：已启用”，单独提示支付服务商暂时不可用与“无法确认服务端状态，请重新读取”，点击重读后与服务端状态对齐；
// 2. 禁止在空 2xx（""、204、{} 或缺少持久化版本/确认回执字段）时伪造回执编号与固定时间或将申请中草稿显示为已生效：
//    覆盖自动充值、月度预算、税务开票抬头三类保存请求，空回执不更改最后确认状态，提示“服务端未返回确认回执”并支持重读核实；
// 3. 保存严格以服务端持久化确认版本与 GET 回读为准：收到持久化确认版本后更新确认态，手动重读与整页刷新后状态、金额、版本号与时间戳 100% 一致，
//    全程包含英文（en）零中文残留与零原始 UUID 校验，且不触发任何真实充值扣款请求。

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WalletCurrency } from '@platform/core'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@/components/ui/toast-viewport'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUDGET_INVOICE_DIR = resolve(HERE, '../src/app/wallet/budget-invoice')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

interface WalletBudgetInvoiceSummaryInput {
  readonly apiConnected?: boolean
  readonly pspConnected?: boolean
  readonly providerUnavailable?: boolean
  readonly version?: number | string
  readonly role?: string
  readonly currency?: WalletCurrency
  readonly availableBalanceMinor?: bigint | number | string
  readonly monthUsedMinor?: bigint | number | string
  readonly budget?: {
    readonly version?: number | string
    readonly monthlyCapMinor?: bigint | number | string
    readonly warningRatioPct?: number
    readonly lowBalanceThresholdMinor?: bigint | number | string
    readonly hardStopOnCap?: boolean
    readonly zeroBalanceToastEnabled?: boolean
    readonly zeroBalanceInboxEnabled?: boolean
    readonly updatedAt?: string
  }
  readonly autoTopup?: {
    readonly version?: number | string
    readonly enabled?: boolean
    readonly triggerBelowMinor?: bigint | number | string
    readonly rechargeAmountMinor?: bigint | number | string
    readonly monthlyAutoCapMinor?: bigint | number | string
    readonly monthAutoTopupUsedMinor?: bigint | number | string
    readonly updatedAt?: string
  }
  readonly invoiceProfile?: {
    readonly version?: number | string
    readonly configured?: boolean
    readonly legalName?: string
    readonly taxId?: string
    readonly registeredAddress?: string
    readonly billingEmail?: string
    readonly updatedAt?: string
  }
  readonly rateVersions?: readonly unknown[]
  readonly inAppMessages?: readonly unknown[]
}

interface WalletBudgetInvoiceWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletBudgetInvoiceSummaryInput
  readonly defaultDialogMode?: 'budget' | 'auto_topup' | 'invoice' | 'rates' | null
}

interface WalletBudgetInvoiceWorkbenchModule {
  readonly WalletBudgetInvoiceWorkbench: ComponentType<WalletBudgetInvoiceWorkbenchProps>
}

interface WalletBudgetInvoiceDot5ModelModule {
  readonly normalizeWalletBudgetInvoiceSnapshot: (input?: WalletBudgetInvoiceSummaryInput) => {
    readonly pspConnected: boolean
    readonly providerUnavailable: boolean
    readonly version: string
    readonly autoTopup: {
      readonly enabled: boolean
      readonly version: string
      readonly triggerBelowMinor: bigint
      readonly rechargeAmountMinor: bigint
      readonly monthlyAutoCapMinor: bigint
      readonly updatedAt: string
    }
  }
  readonly parseAutoTopupSaveConfirmation: (params: {
    readonly status: number
    readonly rawBody: unknown
    readonly submitted: {
      readonly enabled: boolean
      readonly triggerBelowMinor: bigint
      readonly rechargeAmountMinor: bigint
      readonly monthlyAutoCapMinor: bigint
    }
    readonly currentMonthAutoTopupUsedMinor?: bigint
  }) =>
    | {
        readonly confirmed: true
        readonly shortRef: string
        readonly version: string
        readonly updatedAt: string
        readonly autoTopup: {
          readonly enabled: boolean
          readonly triggerBelowMinor: bigint
          readonly rechargeAmountMinor: bigint
          readonly monthlyAutoCapMinor: bigint
          readonly updatedAt: string
          readonly version: string
        }
      }
    | { readonly confirmed: false; readonly reason: string }
  readonly parseBudgetSaveConfirmation: (params: {
    readonly status: number
    readonly rawBody: unknown
    readonly submitted: {
      readonly monthlyCapMinor: bigint
      readonly warningRatioPct: number
      readonly lowBalanceThresholdMinor: bigint
      readonly hardStopOnCap: boolean
      readonly zeroBalanceToastEnabled: boolean
      readonly zeroBalanceInboxEnabled: boolean
    }
  }) => { readonly confirmed: true; readonly shortRef: string; readonly version: string; readonly updatedAt: string } | { readonly confirmed: false }
  readonly parseInvoiceSaveConfirmation: (params: {
    readonly status: number
    readonly rawBody: unknown
    readonly submitted: {
      readonly legalName: string
      readonly taxId: string
      readonly registeredAddress: string
      readonly billingEmail: string
    }
  }) => { readonly confirmed: true; readonly shortRef: string; readonly version: string; readonly updatedAt: string } | { readonly confirmed: false }
}

async function loadBudgetInvoiceModule<T>(fileName: string): Promise<T> {
  return (await import(/* @vite-ignore */ join(BUDGET_INVOICE_DIR, fileName))) as T
}

function mustQuery<E extends Element>(container: ParentNode, selector: string): E {
  const found = container.querySelector<E>(selector)
  if (!found) throw new Error(`Expected element matching selector: ${selector}`)
  return found
}

function withIntlAndToast(locale: EnabledAdminLocale, children: ReactNode) {
  return h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, h(ToastProvider, { locale, children }))
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setCheckboxChecked(el: HTMLInputElement, checked: boolean): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set
  setter?.call(el, checked)
  el.dispatchEvent(new Event('click', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(
    JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? String(value) : value)),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    },
  )
}

function createEnabledServerFixture(): WalletBudgetInvoiceSummaryInput {
  return {
    apiConnected: true,
    pspConnected: true,
    providerUnavailable: false,
    version: 'v1',
    role: 'owner',
    currency: 'CNY',
    availableBalanceMinor: '85000',
    monthUsedMinor: '110000',
    budget: {
      version: 'v1',
      monthlyCapMinor: '200000', // ¥ 2,000.00
      warningRatioPct: 80,
      lowBalanceThresholdMinor: '20000',
      hardStopOnCap: true,
      zeroBalanceToastEnabled: true,
      zeroBalanceInboxEnabled: true,
      updatedAt: '2026-12-17 08:00 UTC',
    },
    autoTopup: {
      version: 'v1',
      enabled: true,
      triggerBelowMinor: '25000', // ¥ 250.00
      rechargeAmountMinor: '60000', // ¥ 600.00
      monthlyAutoCapMinor: '300000', // ¥ 3,000.00
      monthAutoTopupUsedMinor: '0',
      updatedAt: '2026-12-17 08:00 UTC',
    },
    invoiceProfile: {
      version: 'v1',
      configured: true,
      legalName: 'Shanghai Yirui Export Equipment Co., Ltd.',
      taxId: '91310115MA1K48927X',
      registeredAddress: 'Room 602, No. 88 Keyuan Road, Pudong New Area, Shanghai',
      billingEmail: 'ap-billing@yirui-export.example.com',
      updatedAt: '2026-12-17 08:00 UTC',
    },
    rateVersions: [],
    inAppMessages: [],
  }
}

describe('ADM-WALLET-BUDGET-INVOICE · Dot5 独立复核自愈锁测（503 状态分离与保留最后确认启用态、空 2xx 零伪造回执、服务端版本与回读刷新一致性）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWorkbench(props: WalletBudgetInvoiceWorkbenchProps): Promise<void> {
    const { WalletBudgetInvoiceWorkbench } = await loadBudgetInvoiceModule<WalletBudgetInvoiceWorkbenchModule>('wallet-budget-invoice-workbench.tsx')
    await act(async () => {
      root.render(withIntlAndToast(props.locale, h(WalletBudgetInvoiceWorkbench, props)))
    })
    await flushUi()
  }

  it('① 已启用自动充值 → 保存收到 503 仍标记“最后一次服务端确认：已启用”，服务商不可用与策略停用严格分离，提示无法确认并支持一键重读核实', async () => {
    const model = await loadBudgetInvoiceModule<WalletBudgetInvoiceDot5ModelModule>('wallet-budget-invoice-model.ts')
    // 领域模型层：providerUnavailable=true 或 pspConnected 抖动均不得将服务端已开启的 autoTopup.enabled 篡改为 false
    const normalizedUnavailable = model.normalizeWalletBudgetInvoiceSnapshot({
      ...createEnabledServerFixture(),
      providerUnavailable: true,
    })
    expect(normalizedUnavailable.providerUnavailable).toBe(true)
    expect(normalizedUnavailable.autoTopup.enabled).toBe(true)
    expect(normalizedUnavailable.autoTopup.version).toBe('v1')

    const requestedEndpoints: string[] = []
    let serverSnapshot = createEnabledServerFixture()

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        requestedEndpoints.push(`${method} ${url}`)

        if (method === 'PUT' && url.endsWith('/api/wallet/auto-topup')) {
          return jsonResponse({ error: 'payment_provider_temporarily_unavailable' }, 503)
        }
        if (method === 'PUT' && url.endsWith('/api/wallet/budget')) {
          return jsonResponse({ error: 'service_unavailable' }, 503)
        }
        return jsonResponse(serverSnapshot, 200)
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })

    // 初始服务端确认状态：已开启（v1 / 单次 ¥ 600.00）
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('已开启')
    const autoCardBefore = mustQuery<HTMLElement>(host, '[data-card="auto-topup"]')
    expect(mustQuery<HTMLElement>(autoCardBefore, '[data-auto-topup-confirmed-state="enabled"]').textContent).toContain('最后一次服务端确认：已启用')
    expect(mustQuery<HTMLElement>(autoCardBefore, '[data-auto-topup-version="v1"]').textContent).toContain('v1')
    expect(host.querySelector('[data-notice="provider-unavailable"]')).toBeNull()

    // 用户打开自动充值弹层，尝试取消勾选自动充值（拟停用）并修改单次补足额为 900.00，提交保存收到 503
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-auto-topup-dialog"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const autoForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="auto-topup"]')
    const enabledCheck = mustQuery<HTMLInputElement>(autoForm, 'input[type="checkbox"][name="autoTopupEnabled"]')
    const rechargeInput = mustQuery<HTMLInputElement>(autoForm, 'input[name="rechargeAmountMajor"]')

    await act(async () => {
      setCheckboxChecked(enabledCheck, false)
      setControlValue(rechargeInput, '900.00')
      autoForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    // 核心红线 1：严禁把已启用的策略改显示为关闭！总览指标、卡片与弹层内最后确认态均必须保持“已开启 / 最后一次服务端确认：已启用”
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('已开启')
    const autoCardAfter503 = mustQuery<HTMLElement>(host, '[data-card="auto-topup"]')
    expect(mustQuery<HTMLElement>(autoCardAfter503, '[data-auto-topup-confirmed-state="enabled"]').textContent).toContain('最后一次服务端确认：已启用')
    expect(autoCardAfter503.textContent).toContain('¥ 600.00')
    expect(autoCardAfter503.textContent).not.toContain('¥ 900.00')
    expect(mustQuery<HTMLElement>(autoCardAfter503, '[data-auto-topup-version="v1"]').textContent).toContain('v1')

    const dialogLastConfirmed = mustQuery<HTMLElement>(dialog, '[data-dialog-last-confirmed="auto-topup"]')
    expect(dialogLastConfirmed.getAttribute('data-last-confirmed-policy')).toBe('enabled')
    expect(dialogLastConfirmed.textContent).toContain('最后一次服务端确认：已启用')

    // 核心红线 2：支付服务商暂时不可用（providerUnavailable）与平台未接入支付机构（pspConnected=false）严格分离
    expect(host.querySelector('[data-notice="psp-unconnected"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-notice="provider-unavailable"]').textContent).toContain('支付服务商暂时不可用')
    expect(mustQuery<HTMLElement>(autoCardAfter503, '[data-provider-status="unavailable"]').textContent).toContain('支付服务商暂时不可用')
    expect(mustQuery<HTMLButtonElement>(host, 'button[data-action="open-auto-topup-dialog"]').disabled).toBe(false)

    // 核心红线 3：弹层提示无法确认服务端状态，绝不生成已保存回执，并提供“重新读取最新状态”操作
    expect(dialog.querySelector('[data-auto-topup-flow="saved"]')).toBeNull()
    const errorBanner = mustQuery<HTMLElement>(dialog, '[data-dialog-error="submit-failed"][role="alert"]')
    expect(errorBanner.getAttribute('data-provider-unavailable')).toBe('true')
    expect(errorBanner.textContent).toContain('无法确认服务端状态')
    expect(errorBanner.textContent).toContain('重新读取')

    // 验证月度预算保存收到 503 时同样保留最后确认预算（¥ 2,000.00）并提示无法确认与重新读取
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-dialog-tab="budget"]').click()
    })
    await flushUi()
    const budgetForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="budget"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(budgetForm, 'input[name="monthlyCapMajor"]'), '4200.00')
      budgetForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(dialog.querySelector('[data-budget-flow="saved"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="monthly-budget"]').textContent).toContain('¥ 2,000.00')
    expect(mustQuery<HTMLElement>(dialog, '[data-dialog-error="submit-failed"][role="alert"]').textContent).toContain('无法确认服务端状态')

    // 点击“重新读取最新状态”向服务端执行 GET 回读，恢复最新确认快照并清除未确认告警
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-dialog-tab="auto_topup"]').click()
    })
    await flushUi()

    // 在点击重读前再触发一次 503 以便直接点击弹层内“重新读取最新状态”
    await act(async () => {
      mustQuery<HTMLFormElement>(dialog, 'form[data-form="auto-topup"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    serverSnapshot = {
      ...createEnabledServerFixture(),
      providerUnavailable: false,
    }
    const reloadBtn = mustQuery<HTMLButtonElement>(dialog, 'button[data-action="reload-confirmed-state"]')
    expect(reloadBtn.className).toContain('min-h-11')
    await act(async () => reloadBtn.click())
    await flushUi()

    expect(dialog.querySelector('[data-dialog-error="submit-failed"]')).toBeNull()
    expect(host.querySelector('[data-notice="provider-unavailable"]')).toBeNull()
    expect(host.querySelector('[data-provider-status="unavailable"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('已开启')
    expect(mustQuery<HTMLInputElement>(dialog, 'input[type="checkbox"][name="autoTopupEnabled"]').checked).toBe(true)
    expect(requestedEndpoints.some((req) => req.includes('/topup') && !req.includes('/auto-topup'))).toBe(false)
  })

  it('② 空 2xx（""、204、{} 或无确认版本/回执载荷）绝不伪造回执编号与固定时间，绝不把申请中配置显示为已生效', async () => {
    const model = await loadBudgetInvoiceModule<WalletBudgetInvoiceDot5ModelModule>('wallet-budget-invoice-model.ts')

    // 领域模型层：空体、204、202、{}、{ ok: true }、pending 状态一律拒绝确认为已持久化
    for (const unconfirmedCase of [
      { status: 200, rawBody: null },
      { status: 200, rawBody: '' },
      { status: 204, rawBody: null },
      { status: 202, rawBody: { autoTopupId: 'id-1', updatedAt: '2026-12-17 09:00 UTC' } },
      { status: 200, rawBody: {} },
      { status: 200, rawBody: { ok: true } },
      { status: 200, rawBody: { status: 'pending', autoTopupId: 'id-2', updatedAt: '2026-12-17 09:00 UTC' } },
    ]) {
      const parsedAuto = model.parseAutoTopupSaveConfirmation({
        status: unconfirmedCase.status,
        rawBody: unconfirmedCase.rawBody,
        submitted: {
          enabled: true,
          triggerBelowMinor: 30000n,
          rechargeAmountMinor: 100000n,
          monthlyAutoCapMinor: 500000n,
        },
      })
      expect(parsedAuto.confirmed).toBe(false)

      const parsedBudget = model.parseBudgetSaveConfirmation({
        status: unconfirmedCase.status,
        rawBody: unconfirmedCase.rawBody,
        submitted: {
          monthlyCapMinor: 660000n,
          warningRatioPct: 85,
          lowBalanceThresholdMinor: 30000n,
          hardStopOnCap: true,
          zeroBalanceToastEnabled: true,
          zeroBalanceInboxEnabled: true,
        },
      })
      expect(parsedBudget.confirmed).toBe(false)

      const parsedInvoice = model.parseInvoiceSaveConfirmation({
        status: unconfirmedCase.status,
        rawBody: unconfirmedCase.rawBody,
        submitted: {
          legalName: 'Draft Co., Ltd.',
          taxId: '91310115MA1K48927X',
          registeredAddress: 'No. 1 Draft Road, Shanghai',
          billingEmail: 'draft@example.com',
        },
      })
      expect(parsedInvoice.confirmed).toBe(false)
    }

    let autoTopupEmptyKind: 'empty_json' | 'empty_body' = 'empty_json'
    const initialDisabledFixture: WalletBudgetInvoiceSummaryInput = {
      ...createEnabledServerFixture(),
      autoTopup: {
        version: 'v1',
        enabled: false,
        triggerBelowMinor: '20000',
        rechargeAmountMinor: '50000', // ¥ 500.00
        monthlyAutoCapMinor: '300000',
        monthAutoTopupUsedMinor: '0',
        updatedAt: '2026-12-17 08:00 UTC',
      },
    }

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'PUT' && url.endsWith('/api/wallet/auto-topup')) {
          return autoTopupEmptyKind === 'empty_json' ? jsonResponse({}, 200) : new Response('', { status: 200 })
        }
        if (method === 'PUT' && url.endsWith('/api/wallet/budget')) {
          return jsonResponse({}, 200)
        }
        if (method === 'PUT' && url.endsWith('/api/wallet/invoices/profile')) {
          return new Response('', { status: 200 })
        }
        return jsonResponse(initialDisabledFixture, 200)
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })

    // 1) 自动充值提交保存收到 200 {} 与 200 空体：不生成伪造 ATP 编号或固定时间 2026-12-16 15:00 UTC，不改写原已停用确认态
    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-auto-topup-dialog"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const autoForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="auto-topup"]')
    await act(async () => {
      setCheckboxChecked(mustQuery<HTMLInputElement>(autoForm, 'input[type="checkbox"][name="autoTopupEnabled"]'), true)
      setControlValue(mustQuery<HTMLInputElement>(autoForm, 'input[name="rechargeAmountMajor"]'), '1000.00')
      setControlValue(mustQuery<HTMLInputElement>(autoForm, 'input[name="monthlyAutoCapMajor"]'), '5000.00')
      autoForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(dialog.querySelector('[data-auto-topup-flow="saved"]')).toBeNull()
    expect(dialog.textContent).not.toContain('ATP-')
    expect(dialog.textContent).not.toContain('2026-12-16 15:00 UTC')
    const unconfirmedAuto = mustQuery<HTMLElement>(dialog, '[data-dialog-notice="unconfirmed-receipt"][role="alert"]')
    expect(unconfirmedAuto.textContent).toContain('服务端未返回确认回执')
    expect(mustQuery<HTMLButtonElement>(unconfirmedAuto, 'button[data-action="reload-confirmed-state"]').className).toContain('min-h-11')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('未开启')
    expect(mustQuery<HTMLElement>(host, '[data-card="auto-topup"] [data-auto-topup-confirmed-state="disabled"]').textContent).toContain(
      '最后一次服务端确认：已停用',
    )
    expect(mustQuery<HTMLElement>(host, '[data-card="auto-topup"]').textContent).toContain('¥ 500.00')

    autoTopupEmptyKind = 'empty_body'
    await act(async () => {
      autoForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(dialog.querySelector('[data-auto-topup-flow="saved"]')).toBeNull()
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('未开启')

    // 2) 月度预算提交保存收到 200 {}：不生成伪造 BDG 编号或固定时间 2026-12-16 14:00 UTC，不覆写生效预算 ¥ 2,000.00
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-dialog-tab="budget"]').click()
    })
    await flushUi()
    const budgetForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="budget"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(budgetForm, 'input[name="monthlyCapMajor"]'), '6600.00')
      budgetForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(dialog.querySelector('[data-budget-flow="saved"]')).toBeNull()
    expect(dialog.textContent).not.toContain('BDG-')
    expect(dialog.textContent).not.toContain('2026-12-16 14:00 UTC')
    expect(mustQuery<HTMLElement>(dialog, '[data-dialog-notice="unconfirmed-receipt"][role="alert"]').textContent).toContain('服务端未返回确认回执')
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="monthly-budget"]').textContent).toContain('¥ 2,000.00')

    // 3) 税务开票抬头提交保存收到 200 空体：不生成伪造 INV 编号或固定时间 2026-12-16 16:00 UTC，不覆写已归档抬头
    await act(async () => {
      mustQuery<HTMLButtonElement>(dialog, 'button[data-dialog-tab="invoice"]').click()
    })
    await flushUi()
    const invoiceForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="invoice-profile"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(invoiceForm, 'input[name="legalName"]'), 'Unconfirmed Applicant Corp.')
      invoiceForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()
    expect(dialog.querySelector('[data-invoice-flow="saved"]')).toBeNull()
    expect(dialog.textContent).not.toContain('INV-')
    expect(dialog.textContent).not.toContain('2026-12-16 16:00 UTC')
    expect(mustQuery<HTMLElement>(dialog, '[data-dialog-notice="unconfirmed-receipt"][role="alert"]').textContent).toContain('服务端未返回确认回执')
    expect(mustQuery<HTMLElement>(host, '[data-card="invoice-profile"]').textContent).toContain('Shanghai Yirui Export Equipment Co., Ltd.')
    expect(mustQuery<HTMLElement>(host, '[data-card="invoice-profile"]').textContent).not.toContain('Unconfirmed Applicant Corp.')
  })

  it('③ 服务端持久化确认版本与 GET 回读为准：重读与整页刷新后状态、金额、版本号 100% 一致，英文（en）零中文残留且未触发任何真实充值', async () => {
    const calledUrls: string[] = []
    let persistedStore: WalletBudgetInvoiceSummaryInput = createEnabledServerFixture()
    let simulate503InEn = false

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        calledUrls.push(`${method} ${url}`)

        if (method === 'PUT' && url.endsWith('/api/wallet/auto-topup')) {
          if (simulate503InEn) {
            return jsonResponse({ error: 'provider_unavailable' }, 503)
          }
          const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
          const nextAutoTopup = {
            version: 'v2',
            enabled: Boolean(body.enabled),
            triggerBelowMinor: String(body.triggerBelowMinor ?? '35000'),
            rechargeAmountMinor: String(body.rechargeAmountMinor ?? '80000'),
            monthlyAutoCapMinor: String(body.monthlyAutoCapMinor ?? '400000'),
            monthAutoTopupUsedMinor: '0',
            updatedAt: '2026-12-17 10:45 UTC',
          }
          persistedStore = {
            ...persistedStore,
            version: 'v2',
            autoTopup: nextAutoTopup,
          }
          return jsonResponse(
            {
              autoTopupId: '99112233-4455-4666-8777-8899aabbccdd',
              version: 'v2',
              updatedAt: '2026-12-17 10:45 UTC',
              autoTopup: nextAutoTopup,
            },
            200,
          )
        }

        return jsonResponse(persistedStore, 200)
      }),
    )

    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })
    expect(mustQuery<HTMLElement>(host, '[data-card="auto-topup"] [data-auto-topup-version="v1"]').textContent).toContain('v1')

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-auto-topup-dialog"]').click()
    })
    await flushUi()

    const dialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const autoForm = mustQuery<HTMLFormElement>(dialog, 'form[data-form="auto-topup"]')
    await act(async () => {
      setControlValue(mustQuery<HTMLInputElement>(autoForm, 'input[name="triggerBelowMajor"]'), '350.00')
      setControlValue(mustQuery<HTMLInputElement>(autoForm, 'input[name="rechargeAmountMajor"]'), '800.00')
      setControlValue(mustQuery<HTMLInputElement>(autoForm, 'input[name="monthlyAutoCapMajor"]'), '4000.00')
      autoForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const savedReceipt = mustQuery<HTMLElement>(dialog, '[data-auto-topup-flow="saved"]')
    expect(savedReceipt.getAttribute('data-confirmed-version')).toBe('v2')
    expect(savedReceipt.textContent).toContain('v2')
    expect(savedReceipt.textContent).toContain('2026-12-17 10:45 UTC')
    expect(savedReceipt.textContent).toContain('¥ 350.00')
    expect(savedReceipt.textContent).toContain('¥ 800.00')
    expect(savedReceipt.textContent).toContain('¥ 4,000.00')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)

    const statusBeforeRefresh = mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()
    const cardVersionBeforeRefresh = mustQuery<HTMLElement>(host, '[data-card="auto-topup"] [data-auto-topup-version="v2"]').textContent?.trim()

    // 手动触发页面级“重新读取最新状态”，再模拟整页卸载重挂载刷新，断言所有确认字段与版本 100% 一致
    const refreshBtn = mustQuery<HTMLButtonElement>(host, 'button[data-action="refresh-wallet-state"]')
    expect(refreshBtn.className).toContain('min-h-11')
    await act(async () => refreshBtn.click())
    await flushUi()

    await act(async () => root.unmount())
    host.innerHTML = ''
    root = createRoot(host)
    await mountWorkbench({ locale: 'zh-CN', autoFetch: true })

    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe(statusBeforeRefresh)
    expect(mustQuery<HTMLElement>(host, '[data-card="auto-topup"] [data-auto-topup-version="v2"]').textContent?.trim()).toBe(cardVersionBeforeRefresh)
    const cardAfterRefresh = mustQuery<HTMLElement>(host, '[data-card="auto-topup"]')
    expect(mustQuery<HTMLElement>(cardAfterRefresh, '[data-auto-topup-confirmed-state="enabled"]').textContent).toContain('最后一次服务端确认：已启用')
    expect(cardAfterRefresh.textContent).toContain('¥ 350.00')
    expect(cardAfterRefresh.textContent).toContain('¥ 800.00')
    expect(cardAfterRefresh.textContent).toContain('¥ 4,000.00')
    expect(cardAfterRefresh.textContent).toContain('2026-12-17 10:45 UTC')

    // 英文（en）整套刷新与 503 状态分离校验：零中文残留、零原始 UUID、全部控件 min-h-11
    simulate503InEn = true
    await mountWorkbench({ locale: 'en', viewportMode: 'desktop', autoFetch: true })
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('Enabled')
    expect(mustQuery<HTMLElement>(host, '[data-card="auto-topup"] [data-auto-topup-confirmed-state="enabled"]').textContent).toContain(
      'Last server-confirmed: Enabled',
    )

    await act(async () => {
      mustQuery<HTMLButtonElement>(host, 'button[data-action="open-auto-topup-dialog"]').click()
    })
    await flushUi()
    const enDialog = mustQuery<HTMLDialogElement>(host, 'dialog#wallet-budget-invoice-dialog')
    const enForm = mustQuery<HTMLFormElement>(enDialog, 'form[data-form="auto-topup"]')
    await act(async () => {
      setCheckboxChecked(mustQuery<HTMLInputElement>(enForm, 'input[type="checkbox"][name="autoTopupEnabled"]'), false)
      enForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).not.toMatch(RAW_UUID_RE)
    expect(mustQuery<HTMLElement>(host, '[data-wallet-metric="auto-topup-status"]').textContent?.trim()).toBe('Enabled')
    expect(mustQuery<HTMLElement>(host, '[data-notice="provider-unavailable"]').textContent).toContain('Payment provider temporarily unavailable')

    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, select, input:not([type="hidden"]), textarea, a[href]'))
    for (const ctrl of controls) {
      const hasMinH11 = ctrl.className.includes('min-h-11') || Boolean(ctrl.closest('.min-h-11'))
      expect(hasMinH11, `交互控件缺少 min-h-11: ${ctrl.tagName}`).toBe(true)
    }

    // 确认仅访问配置读取与策略保存接口，零真实充值扣款请求
    for (const entry of calledUrls) {
      expect(entry).toMatch(/^(?:GET \/api\/wallet\/budget-invoice|PUT \/api\/wallet\/auto-topup)$/)
    }
  })
})
