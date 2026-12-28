'use client'

import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'
import {
  currencyDecimals,
  formatMinorCurrency,
  formatMinorToMajorInput,
  merchantNoteText,
  parseMajorDecimalToMinorBigInt,
  scrubRawUuids,
  toDomSafeKey,
  type WalletCurrency,
} from './wallet-metering-model'

export const WALLET_METERING_RELOAD_EVENT = 'ops:wallet-metering-reload'

const COPY = {
  en: {
    title: 'Bank transfers awaiting verification',
    subtitle: 'Check each one against the bank statement. The money becomes spendable only after you confirm it.',
    loading: 'Loading transfers…',
    loadFailed: 'Could not load the transfers.',
    retry: 'Retry',
    empty: 'No bank transfers are waiting.',
    remittanceCode: 'Remittance code',
    slip: 'Download transfer slip',
    note: 'Merchant note',
    paidBy: 'Paid by',
    submittedAt: 'Submitted (UTC)',
    bankReference: 'Bank statement reference',
    amount: 'Amount received',
    reason: 'Verification note (4-500 characters)',
    confirm: 'Confirm money received',
    invalid: 'Enter the bank reference, the amount received and a note of at least 4 characters.',
    duplicate: 'This bank reference has already been used.',
    failed: 'The transfer was not credited. Reload the page and check its state.',
    refuseOpen: 'Refuse this transfer',
    refuseReason: 'Internal reason (staff only, 4-500 characters)',
    merchantNote: 'Note the merchant will read (4-500 characters)',
    refuse: 'Refuse transfer',
    refuseInvalid: 'Enter an internal reason and a note for the merchant, at least 4 characters each.',
    refuseFailed: 'The transfer was not refused. Reload the page and check its state.',
    financeOnly: 'Finance or a platform administrator confirms or refuses this transfer.',
    alertsTitle: 'Online payment alerts',
    alertsSubtitle: 'Refunds, disputes and payments that were not credited (last 90 days). Nothing here changes a balance by itself.',
    sandbox: 'SANDBOX',
    kinds: { REFUND: 'Refund', DISPUTE: 'Dispute', MISMATCH: 'Payment does not match the order', LATE_PAYMENT: 'Paid after the order closed' },
  },
  'zh-CN': {
    title: '待核对的银行转账充值',
    subtitle: '逐笔对照银行流水。确认之后这笔钱才可以使用。',
    loading: '正在读取转账…',
    loadFailed: '转账读取失败。',
    retry: '重试',
    empty: '没有待核对的转账。',
    remittanceCode: '转账附言码',
    slip: '下载转账水单',
    note: '商户备注',
    paidBy: '付款户名',
    submittedAt: '提交时间（UTC）',
    bankReference: '银行流水号',
    amount: '实际到账金额',
    reason: '核对说明（4 至 500 字）',
    confirm: '确认到账并入账',
    invalid: '请填写银行流水号、到账金额，以及不少于 4 字的核对说明。',
    duplicate: '这个银行流水号已经用过。',
    failed: '没有入账。请刷新页面查看这笔充值的状态。',
    refuseOpen: '拒绝这笔转账',
    refuseReason: '内部原因（仅员工可见，4 至 500 字）',
    merchantNote: '给商户看的说明（4 至 500 字）',
    refuse: '拒绝转账',
    refuseInvalid: '请填写内部原因和给商户的说明，各不少于 4 字。',
    refuseFailed: '没有拒绝成功。请刷新页面查看这笔充值的状态。',
    financeOnly: '这笔转账由财务或平台管理员确认或拒绝。',
    alertsTitle: '在线支付告警',
    alertsSubtitle: '退款、争议和未能入账的付款（近 90 天）。这里的内容不会自动改动任何余额。',
    sandbox: '沙盒',
    kinds: { REFUND: '退款', DISPUTE: '争议', MISMATCH: '付款与订单不一致', LATE_PAYMENT: '订单关闭后到款' },
  },
} as const

interface PendingTopup {
  readonly topupRef: string
  readonly tenantId: string
  readonly tenantName: string
  readonly tenantLegalName?: string
  readonly currency: WalletCurrency
  readonly amountMinor: string
  readonly note: string | null
  readonly remittanceCode: string
  readonly hasSlip?: boolean
  readonly createdAt: string
}

interface PaymentAlert {
  readonly kind: 'REFUND' | 'DISPUTE' | 'MISMATCH' | 'LATE_PAYMENT'
  readonly sandbox: boolean
  readonly eventName: string | null
  readonly tenantName: string
  readonly currency: WalletCurrency
  readonly amountMinor: string | null
  readonly topupRef: string
  readonly createdAt: string
}

const FIELD = 'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink'

function TopupForm({
  locale,
  copy,
  item,
  canWrite,
  onConfirmed,
}: {
  locale: string
  copy: (typeof COPY)[keyof typeof COPY]
  item: PendingTopup
  canWrite: boolean
  onConfirmed: () => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const domPrefix = toDomSafeKey(item.topupRef, 'tp')
  const bankRefInputId = `${domPrefix}-bank-ref`
  const amountInputId = `${domPrefix}-amount`
  const reasonInputId = `${domPrefix}-reason`
  const rawDisplayName = locale === 'en' ? item.tenantLegalName?.trim() || item.tenantName : item.tenantName
  const displayTenantName = scrubRawUuids(rawDisplayName, 'TNT')
  const safeNote = item.note ? merchantNoteText(scrubRawUuids(item.note, 'LDG'), copy.paidBy) : '—'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = new FormData(event.currentTarget)
    const bankReference = String(form.get('bankReference') ?? '').trim()
    const reason = String(form.get('reason') ?? '').trim()
    const amount = parseMajorDecimalToMinorBigInt(String(form.get('amount') ?? ''), currencyDecimals(item.currency))
    if (!bankReference || reason.length < 4 || !amount.ok) {
      setError(copy.invalid)
      return
    }
    setSaving(true)
    setError(null)
    const result = await postOpsJson(`/api/ops/wallet-metering/topups/${item.topupRef}/confirm`, {
      tenantId: item.tenantId,
      bankReference,
      amountMinor: amount.minor.toString(),
      reason,
    })
    if (result.ok) {
      await onConfirmed()
      setSaving(false)
    } else {
      setError(result.detailCode === 'DUPLICATE_EXTERNAL_REFERENCE' ? copy.duplicate : copy.failed)
      setSaving(false)
    }
  }

  return (
    <article data-bank-topup={item.topupRef} className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{displayTenantName}</h3>
        <span className="font-medium tabular-nums text-ink">{formatMinorCurrency(BigInt(item.amountMinor), item.currency)}</span>
      </div>
      <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
        {[
          [copy.remittanceCode, item.remittanceCode],
          [copy.note, safeNote],
          [copy.submittedAt, item.createdAt.slice(0, 16).replace('T', ' ')],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="font-medium text-ink [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {item.hasSlip ? (
        <a
          data-topup-slip=""
          href={`/api/ops/wallet-metering/topups/${item.topupRef}/slip`}
          download
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {copy.slip}
        </a>
      ) : null}
      {canWrite ? (
        <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0 space-y-1">
            <label htmlFor={bankRefInputId} className="block text-xs font-medium text-ink">
              {copy.bankReference}
            </label>
            <input id={bankRefInputId} name="bankReference" type="text" required maxLength={100} autoComplete="off" spellCheck={false} className={FIELD} />
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor={amountInputId} className="block text-xs font-medium text-ink">
              {`${copy.amount} (${item.currency})`}
            </label>
            <input
              id={amountInputId}
              name="amount"
              type="text"
              required
              inputMode="decimal"
              autoComplete="off"
              defaultValue={formatMinorToMajorInput(BigInt(item.amountMinor), item.currency)}
              className={FIELD}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor={reasonInputId} className="block text-xs font-medium text-ink">
              {copy.reason}
            </label>
            <input id={reasonInputId} name="reason" type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
          </div>
          {error ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger md:col-span-3">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={saving}
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50 md:col-start-3"
          >
            {copy.confirm}
          </button>
        </form>
      ) : null}
      {canWrite ? (
        <RefuseForm copy={copy} item={item} domPrefix={domPrefix} onRefused={onConfirmed} />
      ) : (
        <p data-topup-not-yours="" className="text-xs text-ink-muted">
          {copy.financeOnly}
        </p>
      )}
    </article>
  )
}

function RefuseForm({
  copy,
  item,
  domPrefix,
  onRefused,
}: {
  copy: (typeof COPY)[keyof typeof COPY]
  item: PendingTopup
  domPrefix: string
  onRefused: () => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = new FormData(event.currentTarget)
    const reason = String(form.get('refuseReason') ?? '').trim()
    const merchantNote = String(form.get('merchantNote') ?? '').trim()
    if (reason.length < 4 || merchantNote.length < 4) {
      setError(copy.refuseInvalid)
      return
    }
    setSaving(true)
    setError(null)
    const result = await postOpsJson(`/api/ops/wallet-metering/topups/${item.topupRef}/refuse`, { tenantId: item.tenantId, reason, merchantNote })
    if (result.ok) await onRefused()
    else setError(copy.refuseFailed)
    setSaving(false)
  }

  return (
    <details data-topup-refuse="">
      <summary className="ui-interactive inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-danger">{copy.refuseOpen}</summary>
      <form onSubmit={submit} noValidate className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
        {[
          ['refuseReason', copy.refuseReason],
          ['merchantNote', copy.merchantNote],
        ].map(([name, label]) => (
          <div key={name} className="min-w-0 space-y-1">
            <label htmlFor={`${domPrefix}-${name}`} className="block text-xs font-medium text-ink">
              {label}
            </label>
            <input id={`${domPrefix}-${name}`} name={name} type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
          </div>
        ))}
        {error ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger md:col-span-2">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={saving}
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger bg-surface px-4 py-2 text-sm font-medium text-danger disabled:opacity-50 md:col-start-2"
        >
          {copy.refuse}
        </button>
      </form>
    </details>
  )
}

export function BankTopupPanel({ locale }: { readonly locale: string }) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [data, setData] = useState<{ canWrite: boolean; topups: PendingTopup[]; alerts?: PaymentAlert[] } | 'loading' | 'error'>('loading')

  const load = useCallback(async () => {
    setData('loading')
    try {
      const response = await fetch('/api/ops/wallet-metering/topups', { headers: { Accept: 'application/json' } })
      const body = response.ok ? await response.json() : null
      setData(Array.isArray(body?.topups) ? body : 'error')
    } catch {
      setData('error')
    }
  }, [])

  const handleConfirmed = useCallback(async () => {
    await load()
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(WALLET_METERING_RELOAD_EVENT))
    }
  }, [load])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section data-bank-topup-panel="" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <div className="min-w-0 space-y-1">
        <h2 className="type-h2 text-ink">{copy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>
      {data === 'loading' ? <p className="text-xs text-ink-muted">{copy.loading}</p> : null}
      {data === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-danger">
          {copy.loadFailed}
          <button
            type="button"
            onClick={() => void load()}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink"
          >
            {copy.retry}
          </button>
        </div>
      ) : null}
      {typeof data === 'object' && data.topups.length === 0 ? <p className="text-xs text-ink-muted">{copy.empty}</p> : null}
      {typeof data === 'object'
        ? data.topups.map((item) => (
            <TopupForm key={item.topupRef} locale={locale} copy={copy} item={item} canWrite={data.canWrite} onConfirmed={handleConfirmed} />
          ))
        : null}
      {typeof data === 'object' && data.alerts?.length ? (
        <div data-payment-alerts="" role="status" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <h3 className="type-h3 text-ink">{copy.alertsTitle}</h3>
          <p className="text-xs text-ink">{copy.alertsSubtitle}</p>
          <ul className="space-y-2">
            {data.alerts.map((alert) => (
              <li key={`${alert.topupRef}-${alert.kind}-${alert.eventName}-${alert.createdAt}`} className="text-xs text-ink [overflow-wrap:anywhere]">
                <span className="font-medium">{`${alert.sandbox ? `[${copy.sandbox}] ` : ''}${copy.kinds[alert.kind]}`}</span>
                {` · ${scrubRawUuids(alert.tenantName, 'TNT')} · ${alert.topupRef}`}
                {alert.amountMinor ? ` · ${formatMinorCurrency(BigInt(alert.amountMinor), alert.currency)}` : ''}
                {alert.eventName ? ` · ${alert.eventName}` : ''}
                {` · ${alert.createdAt.slice(0, 16).replace('T', ' ')} UTC`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
