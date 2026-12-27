'use client'

// The bank account merchants send their top-up transfers to. Shown to platform administrators only.
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'

const COPY = {
  en: {
    title: 'Platform receiving account',
    subtitle: 'Merchants see this account in full on the bank transfer form. Until it is saved they are told it is not set up.',
    unset: 'No account is saved yet.',
    loadFailed: 'Could not load the account.',
    accountName: 'Account name',
    bankName: 'Bank name',
    accountNumber: 'Account number or IBAN',
    swiftBic: 'SWIFT / BIC',
    currency: 'Currency (3 letters)',
    reason: 'Reason for this change (4-500 characters)',
    save: 'Save account',
    saved: 'Account saved.',
    failed: 'Not saved. Check every field: the SWIFT / BIC has 8 or 11 characters, the reason at least 4.',
  },
  'zh-CN': {
    title: '平台收款账户',
    subtitle: '商户在对公转账表单上看到这个账户的完整信息。保存之前，商户看到的是尚未设置。',
    unset: '还没有保存收款账户。',
    loadFailed: '收款账户读取失败。',
    accountName: '户名',
    bankName: '开户银行',
    accountNumber: '账号或 IBAN',
    swiftBic: 'SWIFT / BIC',
    currency: '币种（3 个字母）',
    reason: '本次修改的原因（4 至 500 字）',
    save: '保存账户',
    saved: '账户已保存。',
    failed: '没有保存。请检查每一项：SWIFT / BIC 为 8 或 11 位，原因不少于 4 字。',
  },
} as const

const FIELDS = ['accountName', 'bankName', 'accountNumber', 'swiftBic', 'currency', 'reason'] as const
type Account = Record<Exclude<(typeof FIELDS)[number], 'reason'>, string>
const FIELD = 'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink'

export function ReceivingAccountPanel({ locale }: { readonly locale: string }) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const id = useId()
  const [account, setAccount] = useState<Account | null | 'loading' | 'error' | 'hidden'>('loading')
  const [result, setResult] = useState<'saved' | 'failed' | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/ops/wallet-metering/receiving-account', { headers: { Accept: 'application/json' } })
      if (response.status === 403) return setAccount('hidden')
      const body = response.ok ? ((await response.json()) as { account: Account | null }) : undefined
      setAccount(body ? body.account : 'error')
    } catch {
      setAccount('error')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setResult(null)
    const response = await postOpsJson('/api/ops/wallet-metering/receiving-account', Object.fromEntries(new FormData(event.currentTarget)))
    if (response.ok) await load()
    setResult(response.ok ? 'saved' : 'failed')
    setSaving(false)
  }

  if (account === 'loading' || account === 'hidden') return null
  return (
    <section
      data-receiving-account-panel=""
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 className="type-h2 text-ink">{copy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>
      {account === 'error' ? (
        <p role="alert" className="text-xs text-danger">
          {copy.loadFailed}
        </p>
      ) : (
        <form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {account === null ? <p className="text-xs text-ink-muted md:col-span-2">{copy.unset}</p> : null}
          {FIELDS.map((name) => (
            <div key={name} className="min-w-0 space-y-1">
              <label htmlFor={`${id}-${name}`} className="block text-xs font-medium text-ink">
                {copy[name]}
              </label>
              <input
                id={`${id}-${name}`}
                name={name}
                type="text"
                required
                maxLength={name === 'reason' ? 500 : 200}
                autoComplete="off"
                spellCheck={false}
                defaultValue={name === 'reason' ? '' : (account?.[name] ?? '')}
                className={FIELD}
              />
            </div>
          ))}
          {result ? (
            <p
              role={result === 'failed' ? 'alert' : 'status'}
              className={`text-xs font-medium md:col-span-2 ${result === 'failed' ? 'text-danger' : 'text-ink'}`}
            >
              {copy[result]}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={saving}
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50 md:col-start-2"
          >
            {copy.save}
          </button>
        </form>
      )}
    </section>
  )
}
