'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] 钱包与用量桌面工作台：D17（10:1362）+ D30（27:2461）。
// 严格遵循 Tokens v2、7 档字号、MWG sortable-table/responsive-table，零虚构余额与假账单。

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import {
  formatCnyAmount,
  getColumnSort,
  nextSortState,
  pickText,
  type SortState,
  WALLET_BILLING_PRINCIPLES,
  WALLET_USAGE_CATEGORIES,
  type WalletTab,
} from '@/components/desktop/ops-model'
import { MobileTopupActionSheet } from '@/components/mobile/mobile-action-sheets'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SortableHeader } from '@/components/ui/sortable-header'
import { InfoPopover } from '@/components/ui/tooltip'

type LedgerSortKey = 'time' | 'type' | 'description' | 'amount' | 'balance'
type InvoiceSortKey = 'date' | 'item' | 'amount' | 'method' | 'invoice'
type LedgerFilter = 'all' | 'charge' | 'topup'
type WalletDrawerKind = 'budget' | 'topup' | 'usageDetail' | 'invoice' | null

export type WalletUsageCategoryId = 'copy' | 'translation' | 'media' | 'publish' | 'messaging'

const METERED_TASK_OPTIONS = [
  {
    key: 'inquiry.ai_reply_draft',
    zh: '询盘智能回复草稿（4K 输入 / 2K 输出 Token）',
    en: 'Inquiry AI Reply Draft (4K in / 2K out tokens)',
  },
  {
    key: 'catalog.multilingual_translate',
    zh: '商品多语言目录翻译（8K 输入 / 6K 输出 Token）',
    en: 'Catalog Multilingual Translation (8K in / 6K out tokens)',
  },
  {
    key: 'weekly_report.ai_summary',
    zh: '经营周报摘要生成（5K 输入 / 2.5K 输出 Token）',
    en: 'Weekly Operations Summary (5K in / 2.5K out tokens)',
  },
  {
    key: 'social.aggregator_publish',
    zh: '社媒聚合发布按次通道（1 次外部调用）',
    en: 'Social Aggregator Pass-Through Publish (1 call)',
  },
  {
    key: 'kyb.entity_check',
    zh: '企业主体核验按次通道（1 次外部调用）',
    en: 'Corporate Entity Verification Check (1 call)',
  },
] as const

type MeteredTaskKey = (typeof METERED_TASK_OPTIONS)[number]['key']

const COPY = {
  'zh-CN': {
    heading: '钱包与用量',
    subtitle: '建站、托管、询盘和统计免费。钱包只扣模型用量及第三方按次费用；零余额不影响收询盘。',
    transferGovernanceCta: '转账水单与预算授权',
    setBudget: '设置预算上限',
    topUp: '充值',
    tabsAria: '钱包视图切换',
    tabOverview: '概览与流水',
    tabBilling: '账单与发票',
    closeDrawer: '关闭抽屉',
    kpiBalance: '当前余额',
    kpiBalanceHint: '零余额不影响建站与收询盘',
    kpiUsed: '本月已用',
    kpiUsedHint: '尚未设置月度预算上限',
    kpiUsedCapPrefix: '月度预算上限：',
    kpiAutoTopup: '自动充值',
    kpiAutoTopupValue: '未开启',
    kpiAutoTopupHint: '需人工授权后生效',
    kpiInvoices: '本月发票',
    kpiInvoicesValue: '0 张',
    kpiInvoicesHint: '暂无可下载电子发票',
    usageCardTitle: '用量构成（本月）',
    usageDetailBtn: '用量明细',
    usageExportBtn: '用量导出',
    meteredRunnerTitle: '执行按量计费任务',
    meteredRunnerDesc: '按生效公开价目表实时扣减钱包余额并写入扣费流水；余额不足或触达月度预算冻结线时立即拦截。',
    meteredTaskSelectLabel: '选择按量任务',
    meteredRunBtn: '执行并计费',
    meteredRunningBtn: '计费执行中…',
    meteredReadonlyHint: '当前只读角色不可触发按量扣费任务。',
    meteredSuccessPrefix: '已扣费入账：',
    meteredErrInsufficient: '可用余额不足，请先充值后再执行按量任务。',
    meteredErrBudgetFrozen: '已触达月度预算上限并自动冻结，请前往预算授权调整或申请单次放行。',
    meteredErrGeneric: '按量计费执行失败，请稍后重试。',
    ledgerCardTitle: '流水',
    ledgerCaption: '钱包扣费与充值流水',
    ledgerRegionAria: '钱包流水表',
    ledgerSandboxTopup: '沙盒（SANDBOX）测试支付，未收取真实资金',
    ledgerSandboxCharge: '沙盒（SANDBOX）测试扣费，未花费真实资金',
    sandboxTopupCta: '沙盒测试充值',
    ledgerFilterAll: '全部',
    ledgerFilterCharge: '扣费',
    ledgerFilterTopup: '充值',
    datePickerAria: '按日期筛选流水',
    datePickerPlaceholder: '按日期筛选',
    colTime: '时间',
    colType: '类型',
    colDesc: '说明',
    colAmount: '金额',
    colBalance: '余额',
    ledgerEmpty: '暂无流水记录。产生模型调用或充值后将按实耗逐笔记录。',
    billingCrumbRoot: '钱包与用量',
    billingCrumbCurrent: '账单与发票',
    billingHeading: '账单与发票',
    billingSubtitle: '平台功能免费，无套餐；按任务用量和第三方按次费用结算。',
    viewPricingBtn: '查看计费明细',
    invoiceTableTitle: '账单与发票',
    invoiceTableCaption: '历史账单与电子发票列表',
    invoiceRegionAria: '历史账单与发票表',
    colDate: '日期',
    colItem: '项目',
    colMethod: '支付方式',
    colInvoice: '发票',
    colAction: '操作',
    invoiceHistoryNotLoaded: '尚未读取历史账单与发票记录。',
    priceNoticeTitle: '价格调整通知',
    priceNoticeBody: '涨价提前 30 天通知，降价立即生效；已发生用量按当时有效的价目表结算。',
    faqTitle: '计费规则说明',
    faqZeroQ: '余额为零时站点和询盘会停机吗？',
    faqZeroA: '不会。建站、托管、产品目录与询盘收件箱免费运行；余额为零时仅暂停会产生模型或第三方按次费用的自动化任务。',
    faqPassQ: '第三方费用如何对账？',
    faqPassA: '短信、消息推送与社媒发布等外部按次费用独立列账，不混入模型用量，支持随时导出核对。',
    drawerBudgetTitle: '设置月度预算上限',
    drawerBudgetDesc: '到达月度预算上限时自动停止非紧急 AI 与第三方调用，并立即发送紧急通知。',
    drawerTopupTitle: '钱包充值',
    drawerTopupDesc: '充值通道需在接入支付机构并完成企业核验后启用，所有充值记录均自动写入流水与可开票清单。',
    drawerUsageTitle: '本月用量明细',
    drawerUsageDesc: '当前租户本月累计模型用量与第三方按次费用均按真实扣费流水实时汇总。',
    invoiceInfoTitle: '开票说明',
    drawerInvoiceDesc: '尚未读取账单与发票记录。此处仅提供说明，不能申请或下载发票。',
    drawerCurrentBalanceLabel: '当前钱包余额',
    drawerCurrentSpendLabel: '本月累计消耗',
    drawerPolicyLabel: '零余额保护',
    drawerPolicyValue: '零余额绝不中断买家站访问与询盘接收',
    drawerTransferEntryCta: '前往提报转账水单或配置预算守卫',
    mobileTopupTrigger: '快捷选档充值',
    selectedTopupTransferCta: '前往提报所选档位对公水单',
    autoTopupOn: '已开启',
    autoTopupOnHint: '设置已保存；未接入支付机构，不会自动扣款',
    invoiceUnit: ' 张',
    invoicesIssuedHint: '见“账单与发票”页面',
    sandboxBalanceHint: '含沙盒测试余额（无现金价值）：',
    openBillingPage: '打开账单与发票页面',
    billingOnOwnPage: '账单记录与开票申请在账单与发票页面查看。',
    openUsageLedger: '查看逐笔用量账本',
    meteredErrSandboxOnly: '当前余额是沙盒测试余额，不能支付真实按量任务。',
  },
  en: {
    heading: 'Wallet & Usage',
    subtitle:
      'Site builder, hosting, inquiries, and analytics are free. Wallet only covers model usage and pass-through third-party fees; zero balance never blocks inquiries.',
    transferGovernanceCta: 'Transfer Slip & Budget',
    setBudget: 'Set Budget Cap',
    topUp: 'Top Up',
    tabsAria: 'Wallet views',
    tabOverview: 'Overview & Ledger',
    tabBilling: 'Billing & Invoices',
    closeDrawer: 'Close drawer',
    kpiBalance: 'Current Balance',
    kpiBalanceHint: 'Zero balance never blocks site or inquiries',
    kpiUsed: 'Used This Month',
    kpiUsedHint: 'Monthly budget cap not configured',
    kpiUsedCapPrefix: 'Monthly cap: ',
    kpiAutoTopup: 'Auto Top-Up',
    kpiAutoTopupValue: 'Off',
    kpiAutoTopupHint: 'Requires explicit member authorization',
    kpiInvoices: 'Invoices This Month',
    kpiInvoicesValue: '0',
    kpiInvoicesHint: 'No downloadable invoices yet',
    usageCardTitle: 'Usage Breakdown (This Month)',
    usageDetailBtn: 'Usage Details',
    usageExportBtn: 'Export Usage',
    meteredRunnerTitle: 'Run Metered Task',
    meteredRunnerDesc:
      'Settles real metered charges against your wallet balance using the active published rate card and blocks immediately when balance is insufficient or frozen by budget.',
    meteredTaskSelectLabel: 'Metered task',
    meteredRunBtn: 'Execute & Charge',
    meteredRunningBtn: 'Charging…',
    meteredReadonlyHint: 'Read-only members cannot execute metered tasks.',
    meteredSuccessPrefix: 'Charged to ledger: ',
    meteredErrInsufficient: 'Insufficient available balance. Top up your wallet before running metered tasks.',
    meteredErrBudgetFrozen: 'Monthly budget freeze reached. Update your budget cap or authorize a single-batch overrun.',
    meteredErrGeneric: 'Metered task charge failed. Please try again.',
    ledgerCardTitle: 'Ledger',
    ledgerCaption: 'Wallet charges and top-up ledger',
    ledgerRegionAria: 'Wallet ledger table',
    ledgerSandboxTopup: 'SANDBOX test payment, no real money collected',
    ledgerSandboxCharge: 'SANDBOX test charge, no real money spent',
    sandboxTopupCta: 'Sandbox test top-up',
    ledgerFilterAll: 'All',
    ledgerFilterCharge: 'Charges',
    ledgerFilterTopup: 'Top-Ups',
    datePickerAria: 'Filter ledger by date',
    datePickerPlaceholder: 'Filter by date',
    colTime: 'Time',
    colType: 'Type',
    colDesc: 'Description',
    colAmount: 'Amount',
    colBalance: 'Balance',
    ledgerEmpty: 'No ledger entries yet. Charges and top-ups will be recorded per transaction once active.',
    billingCrumbRoot: 'Wallet & Usage',
    billingCrumbCurrent: 'Billing & Invoices',
    billingHeading: 'Billing & Invoices',
    billingSubtitle: 'Platform features are free with no subscription tiers; settled strictly by task usage and per-use third-party fees.',
    viewPricingBtn: 'Pricing Details',
    invoiceTableTitle: 'Billing & Invoices',
    invoiceTableCaption: 'Billing statements and invoices table',
    invoiceRegionAria: 'Billing statements and invoices table',
    colDate: 'Date',
    colItem: 'Item',
    colMethod: 'Method',
    colInvoice: 'Invoice',
    colAction: 'Action',
    invoiceHistoryNotLoaded: 'Billing statements and invoices have not been loaded.',
    priceNoticeTitle: 'Pricing Change Policy',
    priceNoticeBody:
      'Price increases are announced at least 30 days in advance; reductions take effect immediately. Past usage settles at the rate in effect when consumed.',
    faqTitle: 'Billing Rules',
    faqZeroQ: 'Does a zero balance take down my site or stop inquiries?',
    faqZeroA: 'No. Hosting, catalog, and inquiry inbox remain free and online; only metered AI and third-party automated tasks pause at zero balance.',
    faqPassQ: 'How are third-party fees itemized?',
    faqPassA: 'SMS, messaging, and social publishing pass-through charges are listed separately from model usage and can be exported anytime.',
    drawerBudgetTitle: 'Monthly Budget Cap',
    drawerBudgetDesc: 'When the monthly cap is reached, non-urgent AI and third-party tasks pause automatically and an urgent alert is sent.',
    drawerTopupTitle: 'Top Up Wallet',
    drawerTopupDesc: 'Top-up channels activate once payment providers are connected. Every top-up is logged in the ledger and eligible for invoicing.',
    drawerUsageTitle: 'Monthly Usage Details',
    drawerUsageDesc: 'Month-to-date metered model usage and pass-through charges are aggregated directly from committed ledger entries.',
    invoiceInfoTitle: 'Invoicing information',
    drawerInvoiceDesc: 'Billing and invoice history has not been loaded. This panel is for information only. You can’t request or download invoices here.',
    drawerCurrentBalanceLabel: 'Current Balance',
    drawerCurrentSpendLabel: 'Month-to-Date Spend',
    drawerPolicyLabel: 'Zero-Balance Safeguard',
    drawerPolicyValue: 'Buyer site access and inquiry intake stay unaffected at zero balance',
    drawerTransferEntryCta: 'Open Transfer Slip & Budget Governance',
    mobileTopupTrigger: 'Quick Tier Top-Up',
    selectedTopupTransferCta: 'Continue to Transfer Slip for Selected Tier',
    autoTopupOn: 'On',
    autoTopupOnHint: 'Setting saved; no payment provider is connected, so nothing is charged automatically',
    invoiceUnit: '',
    invoicesIssuedHint: 'See Statements & Invoices',
    sandboxBalanceHint: 'Includes sandbox test credit (no cash value): ',
    openBillingPage: 'Open Statements & Invoices',
    billingOnOwnPage: 'Statements and invoice requests are on the Statements & Invoices page.',
    openUsageLedger: 'Open the itemised usage ledger',
    meteredErrSandboxOnly: 'Your balance is sandbox test credit and cannot pay for a real metered task.',
  },
} as const

export interface WalletOverview {
  readonly currency: string
  readonly availableMicros: string
  readonly spentMicros: string
  readonly monthlyCapMicros?: string | null
  readonly canExecuteUsage?: boolean
  readonly autoTopupEnabled?: boolean
  readonly invoiceCountThisMonth?: number
  readonly sandboxMicros?: string
  /** Every usage charge of the current UTC month, for the export */
  readonly monthUsage?: readonly { readonly at: string; readonly taskKey: string | null; readonly amountMicros: string; readonly sandbox: boolean }[]
  readonly categoryMicros?: Readonly<Record<WalletUsageCategoryId, string>>
  readonly entries: readonly {
    readonly id: string
    readonly at: string
    readonly kind: string
    readonly amountMicros: string
    readonly balanceMicros: string
    readonly taskKey: string | null
    readonly sandbox: boolean
  }[]
}

const LEDGER_KIND_LABEL: Record<string, readonly [en: string, zh: string]> = {
  TOPUP: ['Top-up', '充值'],
  USAGE: ['Charge', '扣费'],
  REFUND: ['Refund', '退款'],
  COMPENSATION: ['Credit', '补偿'],
  ADJUSTMENT: ['Adjustment', '调整'],
}

/** Single charges can be below one cent, so up to four decimals are shown */
function formatMicros(micros: string, currency: string, locale: EnabledAdminLocale): string {
  const digits = { minimumFractionDigits: currency === 'VND' ? 0 : 2, maximumFractionDigits: 4 }
  return `${currency} ${new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'zh-CN', digits).format(Number(micros) / 1_000_000)}`
}

function downloadUsageCsv(currency: string, rows: NonNullable<WalletOverview['monthUsage']>): void {
  const lines = rows.map((r) => [r.at, r.taskKey ?? '', (Number(r.amountMicros) / 1_000_000).toFixed(6), currency, r.sandbox ? 'SANDBOX' : ''].join(','))
  const url = URL.createObjectURL(new Blob([['time_utc,task,amount,currency,note', ...lines].join('\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `wallet-usage-${new Date().toISOString().slice(0, 7)}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

export interface OpsWalletWorkbenchProps {
  locale: EnabledAdminLocale
  /** The workspace's wallet; without one the page shows zero */
  overview?: WalletOverview | null
  /** Online top-up runs as a SANDBOX test payment */
  sandboxTopup?: boolean
  defaultTab?: WalletTab
}

export function OpsWalletWorkbench({ locale, defaultTab = 'overview', overview = null, sandboxTopup = false }: OpsWalletWorkbenchProps) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [liveOverview, setLiveOverview] = useState<WalletOverview | null>(overview)
  const [tab, setTab] = useState<WalletTab>(defaultTab)
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all')
  const [ledgerDate, setLedgerDate] = useState<string>('')
  const [ledgerSort, setLedgerSort] = useState<SortState<LedgerSortKey>>({ key: null, direction: 'none' })
  const [invoiceSort, setInvoiceSort] = useState<SortState<InvoiceSortKey>>({ key: null, direction: 'none' })
  const [drawer, setDrawer] = useState<WalletDrawerKind>(null)
  const [mobileTopupOpen, setMobileTopupOpen] = useState(false)
  const [selectedTopupMinor, setSelectedTopupMinor] = useState<number | null>(null)
  const [selectedTaskKey, setSelectedTaskKey] = useState<MeteredTaskKey>('inquiry.ai_reply_draft')
  const [executingCharge, setExecutingCharge] = useState(false)
  const [chargeFeedback, setChargeFeedback] = useState<{ readonly tone: 'ok' | 'error'; readonly text: string } | null>(null)

  useEffect(() => {
    setLiveOverview(overview)
  }, [overview])

  const activeOverview = liveOverview
  const zeroMoney = activeOverview ? formatMicros('0', activeOverview.currency, locale) : formatCnyAmount(0)
  const balanceText = activeOverview ? formatMicros(activeOverview.availableMicros, activeOverview.currency, locale) : zeroMoney
  const spentText = activeOverview ? formatMicros(activeOverview.spentMicros, activeOverview.currency, locale) : zeroMoney
  const usedHintText =
    activeOverview?.monthlyCapMicros && Number(activeOverview.monthlyCapMicros) > 0
      ? `${t.kpiUsedCapPrefix}${formatMicros(activeOverview.monthlyCapMicros, activeOverview.currency, locale)}`
      : t.kpiUsedHint
  const balanceHint =
    activeOverview && Number(activeOverview.sandboxMicros ?? 0) > 0
      ? `${t.sandboxBalanceHint}${formatMicros(activeOverview.sandboxMicros ?? '0', activeOverview.currency, locale)}`
      : t.kpiBalanceHint
  const invoiceCount = activeOverview?.invoiceCountThisMonth ?? 0

  const totalSpentNum = activeOverview ? Math.max(0, Number(activeOverview.spentMicros)) : 0

  const handleRunMeteredTask = async () => {
    if (!activeOverview || executingCharge || activeOverview.canExecuteUsage === false) return
    setExecutingCharge(true)
    setChargeFeedback(null)

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const idemKey = `ui:${selectedTaskKey}:${Date.now()}`
      const res = await fetch('/api/wallet/usage/charge', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskKey: selectedTaskKey,
          idempotencyKey: idemKey,
          units: 1,
        }),
      })

      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean
        code?: string
        error?: string
        chargeRef?: string
        amountMicros?: string
        currency?: string
        overview?: WalletOverview | null
      } | null

      if (!res.ok || !payload?.ok) {
        const errText =
          payload?.error === 'sandbox_credit_only'
            ? t.meteredErrSandboxOnly
            : res.status === 402 || payload?.code === 'insufficient_balance'
              ? t.meteredErrInsufficient
              : payload?.code === 'budget_frozen'
                ? t.meteredErrBudgetFrozen
                : t.meteredErrGeneric
        setChargeFeedback({ tone: 'error', text: errText })
        return
      }

      if (payload.overview) {
        setLiveOverview(payload.overview)
      }
      const chargedAmountText = formatMicros(payload.amountMicros ?? '0', payload.currency ?? activeOverview.currency, locale)
      setChargeFeedback({
        tone: 'ok',
        text: `${t.meteredSuccessPrefix}${chargedAmountText}${payload.chargeRef ? ` (${payload.chargeRef})` : ''}`,
      })
    } catch {
      setChargeFeedback({ tone: 'error', text: t.meteredErrGeneric })
    } finally {
      setExecutingCharge(false)
    }
  }

  const rows = (activeOverview?.entries ?? [])
    .filter(
      (e) => (ledgerFilter === 'all' || (ledgerFilter === 'topup' ? e.kind === 'TOPUP' : e.kind === 'USAGE')) && (!ledgerDate || e.at.startsWith(ledgerDate)),
    )
    .map((e) => ({
      ...e,
      type: LEDGER_KIND_LABEL[e.kind]?.[locale === 'en' ? 0 : 1] ?? e.kind,
      description: e.sandbox ? (e.kind === 'USAGE' ? t.ledgerSandboxCharge : t.ledgerSandboxTopup) : (e.taskKey ?? ''),
    }))
  if (ledgerSort.key && ledgerSort.direction !== 'none') {
    const key = ledgerSort.key
    const sign = ledgerSort.direction === 'asc' ? 1 : -1
    rows.sort((a, b) => {
      if (key === 'amount') return sign * (Number(a.amountMicros) - Number(b.amountMicros))
      if (key === 'balance') return sign * (Number(a.balanceMicros) - Number(b.balanceMicros))
      const pick = (e: typeof a) => (key === 'time' ? e.at : key === 'type' ? e.type : e.description)
      return sign * pick(a).localeCompare(pick(b))
    })
  }
  const toggleLedgerSort = (key: LedgerSortKey) => setLedgerSort((prev) => nextSortState(prev, key))
  const toggleInvoiceSort = (key: InvoiceSortKey) => setInvoiceSort((prev) => nextSortState(prev, key))

  const drawerMeta = (() => {
    switch (drawer) {
      case 'budget':
        return { title: t.drawerBudgetTitle, desc: t.drawerBudgetDesc }
      case 'topup':
        return { title: t.drawerTopupTitle, desc: t.drawerTopupDesc }
      case 'usageDetail':
        return { title: t.drawerUsageTitle, desc: t.drawerUsageDesc }
      case 'invoice':
        return { title: t.invoiceInfoTitle, desc: t.drawerInvoiceDesc }
      default:
        return null
    }
  })()

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{t.heading}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/wallet/transfer">{t.transferGovernanceCta}</Link>
          </Button>
          <Button type="button" variant="outline" data-mobile-topup-trigger="true" className="min-h-11" onClick={() => setMobileTopupOpen(true)}>
            {t.mobileTopupTrigger}
          </Button>
          {selectedTopupMinor !== null ? (
            <Button asChild variant="default" className="min-h-11">
              <Link href={`/wallet/transfer?amountMinor=${selectedTopupMinor}`} data-selected-topup-transfer-link="true" className="min-h-11">
                {t.selectedTopupTransferCta}
              </Link>
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => setDrawer('budget')}>
            {t.setBudget}
          </Button>
          <Button type="button" onClick={() => setDrawer('topup')}>
            {t.topUp}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label={t.tabsAria}
          value={tab}
          onValueChange={(next) => {
            if (next === 'overview' || next === 'billing') setTab(next)
          }}
        >
          <SegmentedControlItem value="overview">{t.tabOverview}</SegmentedControlItem>
          <SegmentedControlItem value="billing">{t.tabBilling}</SegmentedControlItem>
        </SegmentedControl>

        {tab === 'billing' ? (
          <Breadcrumb aria-label={t.billingCrumbRoot}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <button
                  type="button"
                  onClick={() => setTab('overview')}
                  className="ui-interactive min-h-11 rounded-[4px] font-normal text-ink-muted hover:text-ink"
                >
                  {t.billingCrumbRoot}
                </button>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{t.billingCrumbCurrent}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : null}
      </div>

      {/* 概览与流水 */}
      {tab === 'overview' ? (
        <div className="space-y-5">
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { id: 'balance', label: t.kpiBalance, value: balanceText, hint: balanceHint },
              { id: 'used', label: t.kpiUsed, value: spentText, hint: usedHintText },
              activeOverview?.autoTopupEnabled
                ? { id: 'auto', label: t.kpiAutoTopup, value: t.autoTopupOn, hint: t.autoTopupOnHint }
                : { id: 'auto', label: t.kpiAutoTopup, value: t.kpiAutoTopupValue, hint: t.kpiAutoTopupHint },
              invoiceCount > 0
                ? { id: 'invoices', label: t.kpiInvoices, value: `${invoiceCount}${t.invoiceUnit}`, hint: t.invoicesIssuedHint }
                : { id: 'invoices', label: t.kpiInvoices, value: t.kpiInvoicesValue, hint: t.kpiInvoicesHint },
            ].map((kpi) => (
              <li
                key={kpi.id}
                className="flex flex-col justify-between gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
              >
                <span className="type-body text-ink-muted">{kpi.label}</span>
                <p className="type-metric text-ink">{kpi.value}</p>
                <p className="type-caption text-ink-muted">{kpi.hint}</p>
              </li>
            ))}
          </ul>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)]">
            <div className="min-w-0 space-y-4">
              <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="type-h3 text-ink">{t.usageCardTitle}</h2>
                  <div className="flex items-center gap-1.5">
                    <Button type="button" variant="outline" size="sm" onClick={() => setDrawer('usageDetail')}>
                      {t.usageDetailBtn}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        activeOverview?.monthUsage ? downloadUsageCsv(activeOverview.currency, activeOverview.monthUsage) : setDrawer('usageDetail')
                      }
                    >
                      {t.usageExportBtn}
                    </Button>
                  </div>
                </div>

                <div className="space-y-3">
                  {WALLET_USAGE_CATEGORIES.map((cat) => {
                    const label = pickText(cat.label, locale)
                    const note = pickText(cat.note, locale)
                    const catId = cat.id as WalletUsageCategoryId
                    const catMicros = activeOverview?.categoryMicros?.[catId] ?? '0'
                    const catValueText = activeOverview ? formatMicros(catMicros, activeOverview.currency, locale) : zeroMoney
                    const catNum = Math.max(0, Number(catMicros))
                    const pct = totalSpentNum > 0 && catNum > 0 ? Math.min(100, Math.max(4, Math.round((catNum / totalSpentNum) * 100))) : 0

                    return (
                      <div key={cat.id} className="space-y-1.5">
                        <DataRow
                          label={label}
                          value={<span className="tabular-nums">{catValueText}</span>}
                          trailing={<InfoPopover triggerLabel={label} title={label} body={note} />}
                        />
                        <div aria-hidden="true" className="h-2 w-full overflow-hidden rounded-[var(--radius-pill)] bg-surface-muted">
                          <div className="h-full rounded-[var(--radius-pill)] bg-brand" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>

              {activeOverview ? (
                <section
                  data-section="metered-task-runner"
                  className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="space-y-1">
                    <h2 className="type-h3 text-ink">{t.meteredRunnerTitle}</h2>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{t.meteredRunnerDesc}</p>
                  </div>

                  {activeOverview.canExecuteUsage === false ? (
                    <p role="status" className="type-caption text-ink-muted">
                      {t.meteredReadonlyHint}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <label htmlFor="wallet-metered-task-select" className="type-body-strong text-ink">
                          {t.meteredTaskSelectLabel}
                        </label>
                        <select
                          id="wallet-metered-task-select"
                          value={selectedTaskKey}
                          onChange={(e) => setSelectedTaskKey(e.target.value as MeteredTaskKey)}
                          disabled={executingCharge}
                          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong"
                        >
                          {METERED_TASK_OPTIONS.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {locale === 'en' ? opt.en : opt.zh}
                            </option>
                          ))}
                        </select>
                      </div>

                      <Button
                        type="button"
                        data-action="execute-metered-task"
                        disabled={executingCharge}
                        aria-busy={executingCharge ? 'true' : undefined}
                        onClick={() => void handleRunMeteredTask()}
                        className="min-h-11 w-full sm:w-auto"
                      >
                        {executingCharge ? t.meteredRunningBtn : t.meteredRunBtn}
                      </Button>
                    </div>
                  )}

                  {chargeFeedback ? (
                    <p
                      role="status"
                      data-charge-feedback={chargeFeedback.tone}
                      className={
                        chargeFeedback.tone === 'ok'
                          ? 'rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 type-caption text-ok [overflow-wrap:anywhere]'
                          : 'rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 type-caption text-danger [overflow-wrap:anywhere]'
                      }
                    >
                      {chargeFeedback.text}
                    </p>
                  ) : null}
                </section>
              ) : null}
            </div>

            <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="type-h3 text-ink">{t.ledgerCardTitle}</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ['all', t.ledgerFilterAll],
                        ['charge', t.ledgerFilterCharge],
                        ['topup', t.ledgerFilterTopup],
                      ] as const
                    ).map(([key, label]) => {
                      const active = ledgerFilter === key
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setLedgerFilter(key)}
                          className={
                            active
                              ? 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-ink bg-ink px-3 py-1 type-caption text-on-brand'
                              : 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3 py-1 type-caption text-ink hover:bg-surface-hover'
                          }
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>
                  <DatePicker
                    value={ledgerDate}
                    onChange={setLedgerDate}
                    aria-label={t.datePickerAria}
                    placeholder={t.datePickerPlaceholder}
                    className="w-40"
                    weekdays={locale === 'en' ? ['M', 'T', 'W', 'T', 'F', 'S', 'S'] : ['一', '二', '三', '四', '五', '六', '日']}
                    formatMonthTitle={locale === 'en' ? (y, m) => `${y}-${String(m).padStart(2, '0')}` : (y, m) => `${y} 年 ${m} 月`}
                    prevMonthLabel={locale === 'en' ? 'Previous month' : '上个月'}
                    nextMonthLabel={locale === 'en' ? 'Next month' : '下个月'}
                  />
                </div>
              </div>

              <section aria-label={t.ledgerRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
                <table className="w-full min-w-[560px] border-collapse text-left">
                  <caption className="sr-only">{t.ledgerCaption}</caption>
                  <thead>
                    <tr className="border-b border-line">
                      <SortableHeader sort={getColumnSort(ledgerSort, 'time')} onSort={() => toggleLedgerSort('time')}>
                        {t.colTime}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(ledgerSort, 'type')} onSort={() => toggleLedgerSort('type')}>
                        {t.colType}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(ledgerSort, 'description')} onSort={() => toggleLedgerSort('description')}>
                        {t.colDesc}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(ledgerSort, 'amount')} onSort={() => toggleLedgerSort('amount')}>
                        {t.colAmount}
                      </SortableHeader>
                      <SortableHeader sort={getColumnSort(ledgerSort, 'balance')} onSort={() => toggleLedgerSort('balance')}>
                        {t.colBalance}
                      </SortableHeader>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-12 text-center type-body text-ink-muted">
                          {t.ledgerEmpty}
                        </td>
                      </tr>
                    ) : (
                      rows.map((e) => (
                        <tr key={e.id} data-ledger-kind={e.kind} className="border-b border-line last:border-b-0">
                          <td className="px-4 py-3 type-caption text-ink-muted tabular-nums">{e.at.slice(0, 16).replace('T', ' ')} UTC</td>
                          <td className="px-4 py-3 type-body text-ink">{e.type}</td>
                          <td className="px-4 py-3 type-body text-ink [overflow-wrap:anywhere]">{e.description}</td>
                          <td className="px-4 py-3 type-body text-ink tabular-nums">{formatMicros(e.amountMicros, activeOverview?.currency ?? '', locale)}</td>
                          <td className="px-4 py-3 type-body text-ink tabular-nums">{formatMicros(e.balanceMicros, activeOverview?.currency ?? '', locale)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </section>
            </section>
          </div>
        </div>
      ) : null}

      {/* 账单与发票 */}
      {tab === 'billing' ? (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h2 text-ink">{t.billingHeading}</h2>
              <p className="type-body text-ink-muted">{t.billingSubtitle}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => setTab('overview')}>
                {t.viewPricingBtn}
              </Button>
              <Button type="button" onClick={() => setDrawer('invoice')}>
                {t.invoiceInfoTitle}
              </Button>
            </div>
          </div>

          <ul className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {WALLET_BILLING_PRINCIPLES.map((card) => {
              const cat = pickText(card.category, locale)
              return (
                <li
                  key={card.id}
                  className={
                    card.highlighted
                      ? 'flex flex-col justify-between gap-3.5 rounded-[var(--radius-card)] border border-brand bg-surface p-5 shadow-[var(--shadow-card)]'
                      : 'flex flex-col justify-between gap-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
                  }
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="type-h3 text-ink">{cat}</h3>
                      {card.badge ? (
                        <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 type-caption text-brand">{pickText(card.badge, locale)}</span>
                      ) : null}
                    </div>
                    <p className="type-h2 text-ink">{pickText(card.headline, locale)}</p>
                    <p className="type-caption text-ink-muted">{pickText(card.explanation, locale)}</p>
                  </div>
                  <div>
                    <Button
                      type="button"
                      variant={card.highlighted ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => (card.id === 'model' ? setTab('overview') : setDrawer('usageDetail'))}
                    >
                      {pickText(card.cta, locale)}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>

          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h3 className="type-h3 text-ink">{t.invoiceTableTitle}</h3>
            <section aria-label={t.invoiceRegionAria} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full min-w-[640px] border-collapse text-left">
                <caption className="sr-only">{t.invoiceTableCaption}</caption>
                <thead>
                  <tr className="border-b border-line">
                    <SortableHeader sort={getColumnSort(invoiceSort, 'date')} onSort={() => toggleInvoiceSort('date')}>
                      {t.colDate}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(invoiceSort, 'item')} onSort={() => toggleInvoiceSort('item')}>
                      {t.colItem}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(invoiceSort, 'amount')} onSort={() => toggleInvoiceSort('amount')}>
                      {t.colAmount}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(invoiceSort, 'method')} onSort={() => toggleInvoiceSort('method')}>
                      {t.colMethod}
                    </SortableHeader>
                    <SortableHeader sort={getColumnSort(invoiceSort, 'invoice')} onSort={() => toggleInvoiceSort('invoice')}>
                      {t.colInvoice}
                    </SortableHeader>
                    <th scope="col" className="bg-surface-muted px-3 py-2 type-body-strong text-ink-muted">
                      {t.colAction}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center type-body text-ink-muted">
                      {activeOverview ? (
                        <>
                          <span className="block">{t.billingOnOwnPage}</span>
                          <Link href="/wallet/billing" className="mt-2 inline-flex min-h-11 items-center text-brand underline">
                            {t.openBillingPage}
                          </Link>
                        </>
                      ) : (
                        t.invoiceHistoryNotLoaded
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>
          </section>

          <section className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h3 className="type-h3 text-ink">{t.priceNoticeTitle}</h3>
            <p className="type-caption text-ink-muted">{t.priceNoticeBody}</p>
          </section>

          <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h3 className="type-h3 text-ink">{t.faqTitle}</h3>
            <Accordion type="multiple">
              <AccordionItem value="zero-balance">
                <AccordionTrigger>{t.faqZeroQ}</AccordionTrigger>
                <AccordionContent>{t.faqZeroA}</AccordionContent>
              </AccordionItem>
              <AccordionItem value="pass-through">
                <AccordionTrigger>{t.faqPassQ}</AccordionTrigger>
                <AccordionContent>{t.faqPassA}</AccordionContent>
              </AccordionItem>
            </Accordion>
          </section>
        </div>
      ) : null}

      <Sheet open={drawer !== null} onOpenChange={(open) => !open && setDrawer(null)}>
        <SheetContent side="right" closeLabel={t.closeDrawer}>
          {drawerMeta ? (
            <>
              <SheetHeader>
                <SheetTitle>{drawerMeta.title}</SheetTitle>
                <SheetDescription>{drawerMeta.desc}</SheetDescription>
              </SheetHeader>
              {drawer !== 'invoice' ? (
                <div className="mt-2 space-y-3">
                  <DataRow label={t.drawerCurrentBalanceLabel} value={balanceText} />
                  <DataRow label={t.drawerCurrentSpendLabel} value={spentText} />
                  <DataRow label={t.drawerPolicyLabel} value={t.drawerPolicyValue} />
                  {drawer === 'usageDetail' ? (
                    <Button asChild variant="outline" className="min-h-11 w-full">
                      <Link href="/wallet/usage-ledger">{t.openUsageLedger}</Link>
                    </Button>
                  ) : null}
                  {drawer === 'topup' || drawer === 'budget' ? (
                    <div className="space-y-2 pt-2">
                      {drawer === 'topup' && sandboxTopup ? (
                        <Button asChild className="min-h-11 w-full">
                          <Link href="/wallet/topup">{t.sandboxTopupCta}</Link>
                        </Button>
                      ) : null}
                      <Button asChild variant="outline" className="min-h-11 w-full">
                        <Link href="/wallet/transfer">{t.drawerTransferEntryCta}</Link>
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </SheetContent>
      </Sheet>

      <MobileTopupActionSheet
        open={mobileTopupOpen}
        onOpenChange={setMobileTopupOpen}
        locale={locale}
        onContinueBankTransfer={(amountMinor) => {
          setSelectedTopupMinor(amountMinor)
          setMobileTopupOpen(false)
        }}
      />
    </div>
  )
}
