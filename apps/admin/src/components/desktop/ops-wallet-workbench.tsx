'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] 钱包与用量桌面工作台：D17（10:1362）+ D30（27:2461）。
// 严格遵循 Tokens v2、7 档字号、MWG sortable-table/responsive-table，零虚构余额与假账单。

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useState } from 'react'
import { walletTaskName } from '@/app/wallet/task-name'
import { formatCnyAmount, pickText, WALLET_BILLING_PRINCIPLES, WALLET_USAGE_CATEGORIES, type WalletTab } from '@/components/desktop/ops-model'
import { ReaderTime } from '@/components/local-time'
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
import { type SortAccessor, useTableSort } from '@/components/ui/use-table-sort'

type LedgerSortKey = 'time' | 'type' | 'description' | 'amount' | 'balance'
type LedgerRow = { at: string; type: string; description: string; amountMicros: string; balanceMicros: string }
const LEDGER_SORT_VALUES: Readonly<Record<LedgerSortKey, SortAccessor<LedgerRow>>> = {
  time: (row) => row.at,
  type: (row) => row.type,
  description: (row) => row.description,
  amount: (row) => Number(row.amountMicros),
  balance: (row) => Number(row.balanceMicros),
}
const INVOICE_SORT_KEYS = ['date', 'item', 'amount', 'method', 'invoice'] as const
type LedgerFilter = 'all' | 'charge' | 'topup'
type WalletDrawerKind = 'budget' | 'topup' | 'usageDetail' | 'invoice' | null

export type WalletUsageCategoryId = 'copy' | 'translation' | 'media' | 'publish' | 'messaging'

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
    lowLineAt: '低余额提醒线：',
    lowLineNone: '仅在余额为零时提醒',
    lowLineChange: '修改提醒线',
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
    drawerBudgetSettingsCta: '打开预算设置',
    drawerBudgetDesc: '到达月度预算上限时自动停止非紧急 AI 与第三方调用，并立即发送紧急通知。',
    drawerTopupTitle: '钱包充值',
    drawerTopupDesc: '银行转账现在就可以用：汇款后上传水单，财务核对后入账。在线支付通道需接入支付机构后启用。所有充值记录均写入流水与可开票清单。',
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
    priceTitle: '按量任务价目',
    priceDesc: '现行公开价目（美元）。本页不会为这些任务扣费；实际发生扣费时会逐笔记入右侧流水。',
    priceUnpublished: '尚未发布价目',
    priceBlocked: '当前模型设置下无法使用',
    ledgerCutNote: '这里只列出最近 50 条。',
    ledgerCutLink: '打开完整用量明细',
    priceOpen: '打开页面',
    publishedTitle: '当前价目表的全部价格',
    perMillion: '每百万 token',
    priceInput: '输入',
    priceOutput: '输出',
    priceCached: '缓存',
    priceUnits: { IMAGE: '每张', VIDEO_SECOND: '每秒', COUNT: '每次' },
    feeTypes: { X_POST: 'X 发帖', AGGREGATOR_POST: '社媒聚合发帖', KYB_CHECK: '企业验证', SMS: '短信', WHATSAPP_MESSAGE: 'WhatsApp 消息' },
    autoTopupOn: '已开启',
    autoTopupOnHint: '设置已保存；未接入支付机构，不会自动扣款',
    invoiceUnit: ' 张',
    invoicesIssuedHint: '见“账单与发票”页面',
    sandboxBalanceHint: '含沙盒测试余额（无现金价值）：',
    openBillingPage: '打开账单与发票页面',
    billingOnOwnPage: '账单记录与开票申请在账单与发票页面查看。',
    openUsageLedger: '查看逐笔用量账本',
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
    lowLineAt: 'Low-balance reminder at ',
    lowLineNone: 'Reminder only at zero balance',
    lowLineChange: 'Change the reminder',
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
    drawerBudgetSettingsCta: 'Open budget settings',
    drawerBudgetDesc: 'When the monthly cap is reached, non-urgent AI and third-party tasks pause automatically and an urgent alert is sent.',
    drawerTopupTitle: 'Top Up Wallet',
    drawerTopupDesc:
      'Bank transfer works now: send the money, upload the slip, and finance credits it after checking. Online payment channels activate once payment providers are connected. Every top-up is logged in the ledger and eligible for invoicing.',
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
    priceTitle: 'Metered task prices',
    priceDesc: 'Published prices in USD. Nothing on this page charges for these tasks; any charge is listed in the ledger entry by entry.',
    priceUnpublished: 'No published price yet',
    priceBlocked: 'Cannot run with your current model setting',
    ledgerCutNote: 'Only the latest 50 entries are listed here.',
    ledgerCutLink: 'Open the full usage ledger',
    priceOpen: 'Open page',
    publishedTitle: 'Every price in the current list',
    perMillion: 'per 1M tokens',
    priceInput: 'input',
    priceOutput: 'output',
    priceCached: 'cached',
    priceUnits: { IMAGE: 'per image', VIDEO_SECOND: 'per second', COUNT: 'each' },
    feeTypes: {
      X_POST: 'X post',
      AGGREGATOR_POST: 'Social aggregator post',
      KYB_CHECK: 'Business verification',
      SMS: 'SMS',
      WHATSAPP_MESSAGE: 'WhatsApp message',
    },
    autoTopupOn: 'On',
    autoTopupOnHint: 'Setting saved; no payment provider is connected, so nothing is charged automatically',
    invoiceUnit: '',
    invoicesIssuedHint: 'See Statements & Invoices',
    sandboxBalanceHint: 'Includes sandbox test credit (no cash value): ',
    openBillingPage: 'Open Statements & Invoices',
    billingOnOwnPage: 'Statements and invoice requests are on the Statements & Invoices page.',
    openUsageLedger: 'Open the itemised usage ledger',
  },
} as const

export interface PublishedPrice {
  readonly code: string
  readonly unit: 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND' | 'COUNT'
  readonly feeType: 'X_POST' | 'AGGREGATOR_POST' | 'KYB_CHECK' | 'SMS' | 'WHATSAPP_MESSAGE' | null
  readonly provider: string | null
  readonly model: string | null
  readonly dataRegion: string | null
  readonly inputMicros: string | null
  readonly outputMicros: string | null
  readonly cachedMicros: string | null
  readonly unitMicros: string | null
}

export interface UsageExportRow {
  readonly reference: string
  readonly at: string
  readonly taskKey: string | null
  readonly model: string
  readonly inputTokens: string
  readonly cachedTokens: string
  readonly outputTokens: string
  readonly unitPrice: string
  readonly fxRate: string
  readonly member: string
  readonly status: string
  readonly outcome: string
  readonly amountMicros: string
  readonly balanceMicros: string
  readonly sandbox: boolean
}

export interface WalletOverview {
  readonly publishedPrices?: readonly PublishedPrice[]
  readonly currency: string
  /** no wallet yet: no currency has been chosen */
  readonly unopened?: boolean
  readonly availableMicros: string
  readonly spentMicros: string
  readonly monthlyCapMicros?: string | null
  readonly canExecuteUsage?: boolean
  readonly lowBalanceLineMicros?: string | null
  readonly canManageWallet?: boolean
  /** The published text price every AI task is charged by; null while none is published */
  /** each metered task with the price of the model that would answer it now */
  readonly taskPrices?: readonly {
    readonly key: string
    readonly href: string
    readonly en: string
    readonly zh: string
    readonly price: { readonly inputUsdMicrosPerMtok: number; readonly outputUsdMicrosPerMtok: number } | null
    readonly blocked: boolean
  }[]
  readonly autoTopupEnabled?: boolean
  readonly invoiceCountThisMonth?: number
  readonly sandboxMicros?: string
  /** sandbox test top-ups of the current UTC month, for the export */
  readonly monthSandboxTopupMicros?: string
  /** Every usage charge of the current UTC month, for the export */
  readonly monthUsage?: readonly UsageExportRow[]
  readonly topupEntries?: WalletOverview['entries']
  readonly chargeEntries?: WalletOverview['entries']
  readonly ledgerCut?: { readonly all: boolean; readonly topup: boolean; readonly charge: boolean }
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
  REFUND_RETURNED: ['Refund returned', '退款退回'],
}

/** Single charges can be below one cent, so up to four decimals are shown */
function formatMicros(micros: string, currency: string, locale: EnabledAdminLocale): string {
  // Every stored digit: rounding could show more money than there is
  const digits = { minimumFractionDigits: currency === 'VND' ? 0 : 2, maximumFractionDigits: 6 }
  const value = new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'zh-CN', digits).format(Number(micros) / 1_000_000)
  return currency ? `${currency} ${value}` : value
}

/** A member's name may hold commas or start like a spreadsheet formula */
const csvCell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function usageCsv(locale: string, currency: string, rows: NonNullable<WalletOverview['monthUsage']>, sandboxTopupMicros?: string): string {
  const amount = (micros: string) => (Number(micros) / 1_000_000).toFixed(6)
  const lines = rows.map((r) =>
    [
      r.at,
      r.reference,
      r.taskKey ? walletTaskName(r.taskKey, locale) : '',
      r.model,
      r.inputTokens,
      r.cachedTokens,
      r.outputTokens,
      r.unitPrice,
      r.fxRate,
      r.member,
      r.status,
      r.outcome,
      amount(r.amountMicros),
      amount(r.balanceMicros),
      currency,
      r.sandbox ? 'SANDBOX' : '',
    ]
      .map(csvCell)
      .join(','),
  )
  const header =
    'time_utc,reference,task,model,input_tokens,cached_tokens,output_tokens,unit_price,exchange_rate,member,status,outcome,amount,balance_after,currency,note'
  // sandbox test top-ups of the month on a line of their own, so that nobody reads them as money paid in
  if (Number(sandboxTopupMicros ?? 0) !== 0) {
    const note = locale === 'en' ? 'of which sandbox test credit, no real money' : '其中沙箱测试额度（非真实资金）'
    lines.push(['', '', note, '', '', '', '', '', '', '', '', '', amount(sandboxTopupMicros ?? '0'), '', currency, 'SANDBOX'].map(csvCell).join(','))
  }
  return [header, ...lines].join('\n')
}

function downloadUsageCsv(locale: string, overview: WalletOverview): void {
  const csv = usageCsv(locale, overview.currency, overview.monthUsage ?? [], overview.monthSandboxTopupMicros)
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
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
  const [tab, setTab] = useState<WalletTab>(defaultTab)
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all')
  const [ledgerDate, setLedgerDate] = useState<string>('')
  const invoiceSort = useTableSort({ columns: INVOICE_SORT_KEYS })
  const [drawer, setDrawer] = useState<WalletDrawerKind>(null)
  const [mobileTopupOpen, setMobileTopupOpen] = useState(false)
  const [selectedTopupMinor, setSelectedTopupMinor] = useState<number | null>(null)
  const activeOverview = overview
  const shownCurrency = activeOverview?.unopened ? '' : (activeOverview?.currency ?? '')
  const zeroMoney = activeOverview ? formatMicros('0', shownCurrency, locale) : formatCnyAmount(0)
  const balanceText = activeOverview ? formatMicros(activeOverview.availableMicros, shownCurrency, locale) : zeroMoney
  const spentText = activeOverview ? formatMicros(activeOverview.spentMicros, shownCurrency, locale) : zeroMoney
  const usedHintText =
    activeOverview?.monthlyCapMicros && Number(activeOverview.monthlyCapMicros) > 0
      ? `${t.kpiUsedCapPrefix}${formatMicros(activeOverview.monthlyCapMicros, shownCurrency, locale)}`
      : t.kpiUsedHint
  const balanceHint =
    activeOverview && Number(activeOverview.sandboxMicros ?? 0) > 0
      ? `${t.sandboxBalanceHint}${formatMicros(activeOverview.sandboxMicros ?? '0', shownCurrency, locale)}`
      : t.kpiBalanceHint
  const invoiceCount = activeOverview?.invoiceCountThisMonth ?? 0

  const totalSpentNum = activeOverview ? Math.max(0, Number(activeOverview.spentMicros)) : 0

  // The server filtered each tab; the page's own filter only narrows a snapshot without those lists
  const serverRows =
    ledgerFilter === 'topup' ? activeOverview?.topupEntries : ledgerFilter === 'charge' ? activeOverview?.chargeEntries : activeOverview?.entries
  const ledgerCut = activeOverview?.ledgerCut?.[ledgerFilter] === true
  const ledgerEntries = (serverRows ?? activeOverview?.entries ?? [])
    .filter(
      (e) => (ledgerFilter === 'all' || (ledgerFilter === 'topup' ? e.kind === 'TOPUP' : e.kind === 'USAGE')) && (!ledgerDate || e.at.startsWith(ledgerDate)),
    )
    .map((e) => ({
      ...e,
      type: LEDGER_KIND_LABEL[e.kind]?.[locale === 'en' ? 0 : 1] ?? e.kind,
      description: e.sandbox ? (e.kind === 'USAGE' ? t.ledgerSandboxCharge : t.ledgerSandboxTopup) : e.taskKey ? walletTaskName(e.taskKey, locale) : '',
    }))
  const ledgerSort = useTableSort({ columns: LEDGER_SORT_VALUES, rows: ledgerEntries })
  const rows = ledgerSort.rows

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
                {kpi.id === 'balance' && activeOverview?.lowBalanceLineMicros !== undefined ? (
                  <p data-low-balance-line="" className="type-caption text-ink [overflow-wrap:anywhere]">
                    {activeOverview.lowBalanceLineMicros === null
                      ? t.lowLineNone
                      : `${t.lowLineAt}${formatMicros(activeOverview.lowBalanceLineMicros, shownCurrency, locale)}`}
                    {activeOverview.canManageWallet ? (
                      <Link href="/wallet/budget-invoice?open=budget" className="flex min-h-11 items-center text-brand underline">
                        {t.lowLineChange}
                      </Link>
                    ) : null}
                  </p>
                ) : null}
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
                      onClick={() => (activeOverview?.monthUsage ? downloadUsageCsv(locale, activeOverview) : setDrawer('usageDetail'))}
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
                    const catValueText = activeOverview ? formatMicros(catMicros, shownCurrency, locale) : zeroMoney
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
                  data-section="wallet-task-prices"
                  className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="space-y-1">
                    <h2 className="type-h3 text-ink">{t.priceTitle}</h2>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{t.priceDesc}</p>
                  </div>
                  <ul className="divide-y divide-line">
                    {(activeOverview.taskPrices ?? []).map((task) => {
                      const price = task.price
                      const money = (micros: number) => formatMicros(String(micros), 'USD', locale)
                      return (
                        <li key={task.key} data-task-price={task.key} className="flex flex-wrap items-center justify-between gap-x-3">
                          <div className="min-w-0 flex-1 py-2">
                            <p className="type-body text-ink [overflow-wrap:anywhere]">{locale === 'en' ? task.en : task.zh}</p>
                            <p className="type-caption text-ink-muted tabular-nums">
                              {price
                                ? locale === 'en'
                                  ? `${money(price.inputUsdMicrosPerMtok)} / 1M input tokens · ${money(price.outputUsdMicrosPerMtok)} / 1M output tokens, by actual usage`
                                  : `每百万输入 Token ${money(price.inputUsdMicrosPerMtok)} · 每百万输出 Token ${money(price.outputUsdMicrosPerMtok)}，按实际用量`
                                : task.blocked
                                  ? t.priceBlocked
                                  : t.priceUnpublished}
                            </p>
                          </div>
                          <Link href={task.href} className="inline-flex min-h-11 items-center type-caption text-brand underline">
                            {t.priceOpen}
                          </Link>
                        </li>
                      )
                    })}
                  </ul>
                  {activeOverview.publishedPrices?.length ? (
                    <div className="space-y-2">
                      <h3 className="type-body-strong text-ink">{t.publishedTitle}</h3>
                      <ul className="divide-y divide-line">
                        {activeOverview.publishedPrices.map((item) => {
                          const money = (micros: string | null) => (micros === null ? '' : formatMicros(micros, 'USD', locale))
                          return (
                            <li key={item.code} data-published-price={item.code} className="py-2">
                              <p className="type-body text-ink [overflow-wrap:anywhere]">
                                {item.feeType
                                  ? `${t.feeTypes[item.feeType]} (${item.code})`
                                  : `${item.provider} ${item.model} (${item.code}, ${item.dataRegion})`}
                              </p>
                              <p className="type-caption text-ink-muted tabular-nums [overflow-wrap:anywhere]">
                                {item.unit === 'TOKEN'
                                  ? [
                                      `${t.priceInput} ${money(item.inputMicros)}`,
                                      `${t.priceOutput} ${money(item.outputMicros)}`,
                                      ...(item.cachedMicros === null ? [] : [`${t.priceCached} ${money(item.cachedMicros)}`]),
                                      t.perMillion,
                                    ].join(' · ')
                                  : `${money(item.unitMicros)} ${t.priceUnits[item.unit]}`}
                              </p>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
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
                      <SortableHeader sort={ledgerSort.dirFor('time')} onSort={() => ledgerSort.toggle('time')}>
                        {t.colTime}
                      </SortableHeader>
                      <SortableHeader sort={ledgerSort.dirFor('type')} onSort={() => ledgerSort.toggle('type')}>
                        {t.colType}
                      </SortableHeader>
                      <SortableHeader sort={ledgerSort.dirFor('description')} onSort={() => ledgerSort.toggle('description')}>
                        {t.colDesc}
                      </SortableHeader>
                      <SortableHeader sort={ledgerSort.dirFor('amount')} onSort={() => ledgerSort.toggle('amount')}>
                        {t.colAmount}
                      </SortableHeader>
                      <SortableHeader sort={ledgerSort.dirFor('balance')} onSort={() => ledgerSort.toggle('balance')}>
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
                          <td className="px-4 py-3 type-caption text-ink-muted tabular-nums">
                            <ReaderTime value={`${e.at.slice(0, 16).replace('T', ' ')} UTC`} />
                          </td>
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
              {ledgerCut ? (
                <p data-ledger-cut="true" className="type-caption text-ink-muted">
                  {t.ledgerCutNote}{' '}
                  {ledgerFilter === 'topup' ? null : (
                    <Link href="/wallet/usage-ledger" className="inline-flex min-h-11 items-center text-brand underline">
                      {t.ledgerCutLink}
                    </Link>
                  )}
                </p>
              ) : null}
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
                    <SortableHeader sort={invoiceSort.dirFor('date')} onSort={() => invoiceSort.toggle('date')}>
                      {t.colDate}
                    </SortableHeader>
                    <SortableHeader sort={invoiceSort.dirFor('item')} onSort={() => invoiceSort.toggle('item')}>
                      {t.colItem}
                    </SortableHeader>
                    <SortableHeader sort={invoiceSort.dirFor('amount')} onSort={() => invoiceSort.toggle('amount')}>
                      {t.colAmount}
                    </SortableHeader>
                    <SortableHeader sort={invoiceSort.dirFor('method')} onSort={() => invoiceSort.toggle('method')}>
                      {t.colMethod}
                    </SortableHeader>
                    <SortableHeader sort={invoiceSort.dirFor('invoice')} onSort={() => invoiceSort.toggle('invoice')}>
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
                      {drawer === 'budget' ? (
                        <Button asChild className="min-h-11 w-full">
                          <Link href="/wallet/budget-invoice">{t.drawerBudgetSettingsCta}</Link>
                        </Button>
                      ) : null}
                      <Button asChild variant="outline" className="h-auto min-h-11 w-full min-w-0 py-2 text-center whitespace-normal">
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
