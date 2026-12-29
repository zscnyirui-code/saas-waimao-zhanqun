'use client'

// A5-17: merchants' requests for their unused wallet balance. Approving deducts the wallet and moves no money; finance
// transfers it outside the platform and records the reference here.
import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'
import { WALLET_METERING_RELOAD_EVENT } from './bank-topup-panel'
import {
  currencyDecimals,
  formatMinorCurrency,
  formatMinorToMajorInput,
  parseMajorDecimalToMinorBigInt,
  scrubRawUuids,
  type WalletCurrency,
} from './wallet-metering-model'

const COPY = {
  en: {
    title: 'Refund requests for unused balance',
    subtitle: 'Approving deducts the wallet. The platform moves no money: transfer it yourself, then record the reference.',
    loading: 'Loading refund requests…',
    loadFailed: 'Could not load the refund requests.',
    retry: 'Retry',
    empty: 'No refund has been requested.',
    requested: 'Requested',
    refundable: 'Can be paid back now',
    requestedBy: 'Requested by',
    requestedAt: 'Requested at (UTC)',
    merchantReason: 'Merchant reason',
    decidedBy: 'Decided by',
    merchantNoteShown: 'Note the merchant reads',
    payout: 'Transfer to merchant',
    fee: 'Fee kept',
    reference: 'Bank or channel reference',
    financeOnly: 'Finance or a platform administrator decides this request.',
    amount: 'Amount to deduct from the wallet',
    feeInput: 'Top-up payment fee to keep (0 if none)',
    route: 'How it is paid back',
    topup: 'Top-up it came from',
    noTopup: 'Not tied to one top-up',
    feeWas: 'fee',
    reason: 'Internal reason (staff only, 4-500 characters)',
    approve: 'Approve and deduct',
    refuseOpen: 'Refuse this request',
    merchantNote: 'Note the merchant will read (4-500 characters)',
    refuse: 'Refuse request',
    sendFirst: 'Send this amount outside the platform, then record its reference:',
    markPaid: 'Record as paid',
    invalid: 'Fill in every field: amounts above the fee, and a reason of at least 4 characters.',
    refuseInvalid: 'Enter an internal reason and a note for the merchant, at least 4 characters each.',
    paidInvalid: 'Enter the reference and a reason of at least 4 characters.',
    failed: 'Nothing was changed. Reload the page and check the request.',
    returnOpen: 'Transfer failed, put the money back',
    returnHint: 'Puts the whole amount back in the wallet after a second person approves it in the adjustment queue below.',
    returnReason: 'Why the transfer failed (4-500 characters)',
    returnSubmit: 'Ask a second person',
    returnPending: 'Transfer reported as failed. A second person has to approve putting the money back.',
    returnInvalid: 'Enter why the transfer failed, at least 4 characters.',
    errors: {
      OVER_REQUESTED: 'You cannot deduct more than the merchant asked for.',
      OVER_REFUNDABLE: 'More than can be paid back now. Compensation and referral credit are never paid out.',
      ROUTE_NEEDS_ONLINE_TOPUP: 'Paying back to the original payment needs an online top-up.',
      FEE_OVER_TOPUP_FEE: 'The fee cannot exceed the payment fee of the chosen top-up.',
      OVER_TOPUP: 'More than is left of that top-up payment after earlier refunds.',
      DUPLICATE_EXTERNAL_REFERENCE: 'This reference already closes another refund.',
      REVERSAL_PENDING: 'Not recorded: this transfer was reported as failed and is waiting for a second person. Do not send it; reload the page.',
    },
    statuses: {
      REQUESTED: 'Waiting for a decision',
      APPROVED: 'Approved, transfer not recorded',
      REJECTED: 'Refused',
      CANCELLED: 'Cancelled',
      PAID: 'Paid',
      FAILED: 'Failed, money returned to the wallet',
    },
    routes: {
      ORIGINAL_BANK_ACCOUNT: 'Original paying bank account',
      SAME_NAME_BANK_ACCOUNT: 'Another account in the payer’s name',
      ORIGINAL_PAYMENT: 'Original online payment',
    },
    methods: { MANUAL: 'Bank transfer', ONLINE: 'Online' },
  },
  'zh-CN': {
    title: '未用余额退款申请',
    subtitle: '批准即从钱包扣款。平台不代为打款：请在平台外转账，再回来记录流水号。',
    loading: '正在读取退款申请…',
    loadFailed: '退款申请读取失败。',
    retry: '重试',
    empty: '还没有退款申请。',
    requested: '申请金额',
    refundable: '当前可退',
    requestedBy: '申请人',
    requestedAt: '申请时间（UTC）',
    merchantReason: '商户说明',
    decidedBy: '处理人',
    merchantNoteShown: '商户看到的说明',
    payout: '应转给商户',
    fee: '扣留手续费',
    reference: '银行流水号或通道退款编号',
    financeOnly: '这份申请由财务或平台管理员处理。',
    amount: '从钱包扣除的金额',
    feeInput: '扣留的充值手续费（没有填 0）',
    route: '退款方式',
    topup: '对应的充值',
    noTopup: '不指定某一笔充值',
    feeWas: '手续费',
    reason: '内部原因（仅员工可见，4 至 500 字）',
    approve: '批准并扣款',
    refuseOpen: '拒绝这份申请',
    merchantNote: '给商户看的说明（4 至 500 字）',
    refuse: '拒绝申请',
    sendFirst: '请在平台外转出这笔金额，然后记录流水号：',
    markPaid: '记为已打款',
    invalid: '请填写每一项：金额须大于手续费，原因不少于 4 字。',
    refuseInvalid: '请填写内部原因和给商户的说明，各不少于 4 字。',
    paidInvalid: '请填写流水号，以及不少于 4 字的原因。',
    failed: '没有任何改动。请刷新页面查看这份申请。',
    returnOpen: '转账失败，把钱退回钱包',
    returnHint: '第二位员工在下方调账队列批准后，整笔金额退回钱包。',
    returnReason: '转账失败的原因（4 至 500 字）',
    returnSubmit: '提交第二人复核',
    returnPending: '已报告转账失败，等待第二位员工批准退回钱包。',
    returnInvalid: '请填写转账失败的原因，不少于 4 字。',
    errors: {
      OVER_REQUESTED: '扣款不能超过商户申请的金额。',
      OVER_REFUNDABLE: '超过当前可退金额。补偿额度和推荐额度不可退。',
      ROUTE_NEEDS_ONLINE_TOPUP: '原路退回需要对应一笔在线充值。',
      FEE_OVER_TOPUP_FEE: '手续费不能超过所选充值当时的支付手续费。',
      OVER_TOPUP: '超过该笔充值扣除此前退款后剩下的金额。',
      DUPLICATE_EXTERNAL_REFERENCE: '这个流水号已经用在另一份退款上。',
      REVERSAL_PENDING: '没有记录：这笔转账已报告失败，正在等第二位员工复核。请不要再转账，刷新页面查看。',
    },
    statuses: {
      REQUESTED: '待处理',
      APPROVED: '已批准，尚未记录打款',
      REJECTED: '已拒绝',
      CANCELLED: '已取消',
      PAID: '已打款',
      FAILED: '打款失败，款项已退回钱包',
    },
    routes: { ORIGINAL_BANK_ACCOUNT: '原付款银行账户', SAME_NAME_BANK_ACCOUNT: '付款方同名的其他账户', ORIGINAL_PAYMENT: '原在线支付原路退回' },
    methods: { MANUAL: '转账', ONLINE: '在线' },
  },
} as const

type Copy = (typeof COPY)[keyof typeof COPY]

interface Topup {
  readonly topupRef: string
  readonly method: 'MANUAL' | 'ONLINE'
  readonly amountMinor: string
  readonly feeMinor: string
  readonly bankReference: string | null
  readonly creditedAt: string
}

interface Refund {
  readonly refundRef: string
  readonly tenantId: string
  readonly tenantName: string
  readonly tenantLegalName: string
  readonly currency: WalletCurrency
  readonly status: keyof Copy['statuses']
  readonly requestedMicros: string
  readonly refundableMicros: string | null
  readonly reason: string | null
  readonly requestedBy: string | null
  readonly createdAt: string
  readonly decidedBy: string | null
  readonly decisionNote: string | null
  readonly feeMinor: string | null
  readonly payoutMinor: string | null
  readonly route: keyof Copy['routes'] | null
  readonly reference: string | null
  readonly reversalPending?: boolean
  readonly topups: readonly Topup[]
}

const FIELD = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink'
const OUTLINE =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-4 py-2 text-sm font-medium disabled:opacity-50'
const PRIMARY =
  'ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50'

const toMinor = (micros: string, currency: WalletCurrency) => BigInt(micros) / (currency === 'VND' ? 1_000_000n : 10_000n)
const money = (micros: string, currency: WalletCurrency) => formatMinorCurrency(toMinor(micros, currency), currency)

function Field({ id, label, children }: { readonly id: string; readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {label}
      </label>
      {children}
    </div>
  )
}

/** A transfer that failed or came back: asks for the second-person reversal */
function TransferFailed({ copy, item, onDone }: { readonly copy: Copy; readonly item: Refund; readonly onDone: () => Promise<void> }) {
  const [key] = useState(() => `refund-failed:${crypto.randomUUID()}`)
  const id = `refund-${item.refundRef}-return`
  if (item.reversalPending) {
    return (
      <p data-refund-return-pending="" className="text-xs font-medium text-ink">
        {copy.returnPending}
      </p>
    )
  }
  return (
    <details data-refund-return="">
      <summary className="ui-interactive inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-danger">{copy.returnOpen}</summary>
      <div className="mt-2">
        <RefundForm
          copy={copy}
          name="failed"
          url={`/api/ops/wallet-metering/refunds/${item.refundRef}/failed`}
          invalid={copy.returnInvalid}
          onDone={onDone}
          submitLabel={copy.returnSubmit}
          submitClass={`${OUTLINE} border-danger bg-surface text-danger`}
          body={(form) => {
            const reason = text(form, 'returnReason')
            return reason.length >= 4 ? { tenantId: item.tenantId, reason, idempotencyKey: key } : null
          }}
        >
          <p className="text-xs text-ink-muted md:col-span-2">{copy.returnHint}</p>
          <Field id={id} label={copy.returnReason}>
            <input id={id} name="returnReason" type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
          </Field>
        </RefundForm>
      </div>
    </details>
  )
}

/** One form that posts one change; a refusal stays next to it */
function RefundForm({
  copy,
  name,
  url,
  body,
  invalid,
  onDone,
  submitLabel,
  submitClass,
  children,
}: {
  readonly copy: Copy
  readonly name: string
  readonly url: string
  readonly body: (form: FormData) => Record<string, unknown> | null
  readonly invalid: string
  readonly onDone: () => Promise<void>
  readonly submitLabel: string
  readonly submitClass: string
  readonly children: React.ReactNode
}) {
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const payload = body(new FormData(event.currentTarget))
    if (!payload) return setError(invalid)
    setSaving(true)
    setError(null)
    const result = await postOpsJson(url, payload)
    if (result.ok) await onDone()
    else setError(copy.errors[result.detailCode as keyof Copy['errors']] ?? copy.failed)
    setSaving(false)
  }

  return (
    <form data-refund-form={name} onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-2">
      {children}
      {error ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger md:col-span-2">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={saving} className={`${submitClass} md:col-start-2`}>
        {submitLabel}
      </button>
    </form>
  )
}

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim()

function Actions({ copy, item, onDone }: { readonly copy: Copy; readonly item: Refund; readonly onDone: () => Promise<void> }) {
  const base = `/api/ops/wallet-metering/refunds/${item.refundRef}`
  const id = (name: string) => `refund-${item.refundRef}-${name}`
  const decimals = currencyDecimals(item.currency)

  if (item.status === 'APPROVED') {
    return (
      <RefundForm
        copy={copy}
        name="paid"
        url={`${base}/paid`}
        invalid={copy.paidInvalid}
        onDone={onDone}
        submitLabel={copy.markPaid}
        submitClass={PRIMARY}
        body={(form) => {
          const reference = text(form, 'reference')
          const reason = text(form, 'reason')
          return reference && reason.length >= 4 ? { tenantId: item.tenantId, reference, reason } : null
        }}
      >
        <p className="text-xs font-medium text-ink md:col-span-2">
          {copy.sendFirst} {formatMinorCurrency(BigInt(item.payoutMinor ?? '0'), item.currency)}
        </p>
        <Field id={id('reference')} label={copy.reference}>
          <input id={id('reference')} name="reference" type="text" required maxLength={100} autoComplete="off" spellCheck={false} className={FIELD} />
        </Field>
        <Field id={id('paid-reason')} label={copy.reason}>
          <input id={id('paid-reason')} name="reason" type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
        </Field>
      </RefundForm>
    )
  }

  const asked = BigInt(item.requestedMicros)
  const available = BigInt(item.refundableMicros ?? '0')
  const suggested = toMinor(String(asked < available ? asked : available), item.currency)
  return (
    <div className="space-y-2">
      <RefundForm
        copy={copy}
        name="approve"
        url={`${base}/decide`}
        invalid={copy.invalid}
        onDone={onDone}
        submitLabel={copy.approve}
        submitClass={PRIMARY}
        body={(form) => {
          const amount = parseMajorDecimalToMinorBigInt(text(form, 'amount'), decimals)
          const feeText = text(form, 'fee')
          const fee = /^0+([.]0+)?$/.test(feeText) ? { ok: true as const, minor: 0n } : parseMajorDecimalToMinorBigInt(feeText, decimals)
          const reason = text(form, 'reason')
          if (!amount.ok || !fee.ok || amount.minor <= fee.minor || reason.length < 4) return null
          return {
            tenantId: item.tenantId,
            decision: 'APPROVE',
            amountMinor: amount.minor.toString(),
            feeMinor: fee.minor.toString(),
            route: text(form, 'route'),
            topupRef: text(form, 'topupRef'),
            reason,
          }
        }}
      >
        <Field id={id('amount')} label={`${copy.amount} (${item.currency})`}>
          <input
            id={id('amount')}
            name="amount"
            type="text"
            required
            inputMode="decimal"
            autoComplete="off"
            defaultValue={formatMinorToMajorInput(suggested, item.currency)}
            className={FIELD}
          />
        </Field>
        <Field id={id('fee')} label={`${copy.feeInput} (${item.currency})`}>
          <input id={id('fee')} name="fee" type="text" required inputMode="decimal" autoComplete="off" defaultValue="0" className={FIELD} />
        </Field>
        <Field id={id('route')} label={copy.route}>
          <select id={id('route')} name="route" defaultValue="ORIGINAL_BANK_ACCOUNT" className={FIELD}>
            {Object.entries(copy.routes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field id={id('topup')} label={copy.topup}>
          <select id={id('topup')} name="topupRef" className={FIELD}>
            {item.topups.map((t) => (
              <option key={t.topupRef} value={t.topupRef}>
                {[
                  t.creditedAt.slice(0, 10),
                  copy.methods[t.method],
                  formatMinorCurrency(BigInt(t.amountMinor), item.currency),
                  `${copy.feeWas} ${formatMinorCurrency(BigInt(t.feeMinor), item.currency)}`,
                  t.bankReference,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </option>
            ))}
            <option value="">{copy.noTopup}</option>
          </select>
        </Field>
        <Field id={id('reason')} label={copy.reason}>
          <input id={id('reason')} name="reason" type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
        </Field>
      </RefundForm>
      <details data-refund-refuse="">
        <summary className="ui-interactive inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-danger">{copy.refuseOpen}</summary>
        <div className="mt-2">
          <RefundForm
            copy={copy}
            name="refuse"
            url={`${base}/decide`}
            invalid={copy.refuseInvalid}
            onDone={onDone}
            submitLabel={copy.refuse}
            submitClass={`${OUTLINE} border-danger bg-surface text-danger`}
            body={(form) => {
              const reason = text(form, 'refuseReason')
              const merchantNote = text(form, 'merchantNote')
              return reason.length >= 4 && merchantNote.length >= 4 ? { tenantId: item.tenantId, decision: 'REFUSE', reason, merchantNote } : null
            }}
          >
            <Field id={id('refuse-reason')} label={copy.reason}>
              <input id={id('refuse-reason')} name="refuseReason" type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
            </Field>
            <Field id={id('note')} label={copy.merchantNote}>
              <input id={id('note')} name="merchantNote" type="text" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
            </Field>
          </RefundForm>
        </div>
      </details>
    </div>
  )
}

export function RefundRequestPanel({ locale }: { readonly locale: string }) {
  const copy: Copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [data, setData] = useState<{ canWrite: boolean; requests: Refund[] } | 'loading' | 'error'>('loading')

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/ops/wallet-metering/refunds', { headers: { Accept: 'application/json' } })
      const body = response.ok ? await response.json() : null
      setData(Array.isArray(body?.requests) ? body : 'error')
    } catch {
      setData('error')
    }
  }, [])

  const changed = useCallback(async () => {
    await load()
    // the balances and ledger further down the page changed too
    window.dispatchEvent(new CustomEvent(WALLET_METERING_RELOAD_EVENT))
  }, [load])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section
      data-refund-request-panel=""
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 className="type-h2 text-ink">{copy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>
      {data === 'loading' ? <p className="text-xs text-ink-muted">{copy.loading}</p> : null}
      {data === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-danger">
          {copy.loadFailed}
          <button type="button" onClick={() => void load()} className={`${OUTLINE} border-line-strong bg-surface text-ink`}>
            {copy.retry}
          </button>
        </div>
      ) : null}
      {typeof data === 'object' && data.requests.length === 0 ? <p className="text-xs text-ink-muted">{copy.empty}</p> : null}
      {typeof data === 'object'
        ? data.requests.map((item) => {
            const open = item.status === 'REQUESTED' || item.status === 'APPROVED'
            const rows: (readonly [string, string | null])[] = [
              [copy.requestedBy, item.requestedBy],
              [copy.requestedAt, item.createdAt.slice(0, 16).replace('T', ' ')],
              [copy.merchantReason, item.reason ? scrubRawUuids(item.reason, 'LDG') : '—'],
              [copy.refundable, item.refundableMicros === null ? null : money(item.refundableMicros, item.currency)],
              [copy.decidedBy, item.decidedBy],
              [copy.merchantNoteShown, item.decisionNote],
              [copy.payout, item.payoutMinor === null ? null : formatMinorCurrency(BigInt(item.payoutMinor), item.currency)],
              [copy.fee, item.feeMinor === null ? null : formatMinorCurrency(BigInt(item.feeMinor), item.currency)],
              [copy.route, item.route === null ? null : copy.routes[item.route]],
              [copy.reference, item.reference],
            ]
            return (
              <article
                key={item.refundRef}
                data-refund-request={item.status}
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">
                    {scrubRawUuids(locale === 'en' ? item.tenantLegalName || item.tenantName : item.tenantName, 'TNT')}
                  </h3>
                  <span className="font-medium tabular-nums text-ink">
                    {copy.requested} {money(item.requestedMicros, item.currency)}
                  </span>
                </div>
                <p className="text-xs font-medium text-ink">{copy.statuses[item.status]}</p>
                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  {rows
                    .filter(([, value]) => value)
                    .map(([label, value]) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-ink-muted">{label}</dt>
                        <dd className="font-medium text-ink [overflow-wrap:anywhere]">{value}</dd>
                      </div>
                    ))}
                </dl>
                {open && data.canWrite && !item.reversalPending ? <Actions copy={copy} item={item} onDone={changed} /> : null}
                {data.canWrite && (item.status === 'APPROVED' || item.status === 'PAID') ? <TransferFailed copy={copy} item={item} onDone={changed} /> : null}
                {open && !data.canWrite ? <p className="text-xs text-ink-muted">{copy.financeOnly}</p> : null}
              </article>
            )
          })
        : null}
    </section>
  )
}
