'use client'

// The bank account merchants send their top-up transfers to. Only platform administrators see or change it; others are told so.
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react'
import { postOpsJson } from '@/components/ops-post'

const COPY = {
  en: {
    title: 'Platform receiving account',
    subtitle: 'Merchants see this account in full on the bank transfer form. Until it is saved they are told it is not set up.',
    unset: 'No account is saved yet.',
    adminOnly: 'Only a platform administrator sees or changes the account merchants send transfers to.',
    loadFailed: 'Could not load the account.',
    accountName: 'Account name',
    bankName: 'Bank name',
    accountNumber: 'Account number or IBAN',
    swiftBic: 'SWIFT / BIC',
    currency: 'Currency (USD, MYR, SGD, VND or CNY)',
    reason: 'Reason for this change (4-500 characters)',
    totpCode: 'Authenticator code (6 digits)',
    save: 'Save account',
    changed: 'Not saved: someone else changed the account. The current one is shown now; check it and save again.',
    totp: 'Not saved: the authenticator code is wrong or already used. Wait for the next code.',
    locked: 'Not saved: too many wrong codes. Sign-in is locked for 15 minutes.',
    saved: 'Account saved.',
    failed: 'Not saved. Check every field: the SWIFT / BIC has 8 or 11 characters, an IBAN has valid check digits, the reason at least 4.',
  },
  'zh-CN': {
    title: '平台收款账户',
    subtitle: '商户在对公转账表单上看到这个账户的完整信息。保存之前，商户看到的是尚未设置。',
    unset: '还没有保存收款账户。',
    adminOnly: '商户转账用的收款账户只有平台管理员可以查看和修改。',
    loadFailed: '收款账户读取失败。',
    accountName: '户名',
    bankName: '开户银行',
    accountNumber: '账号或 IBAN',
    swiftBic: 'SWIFT / BIC',
    currency: '币种（USD、MYR、SGD、VND 或 CNY）',
    reason: '本次修改的原因（4 至 500 字）',
    totpCode: '身份验证器动态码（6 位）',
    save: '保存账户',
    changed: '没有保存：别人刚改过收款账户。现在显示的是最新内容，请核对后再保存。',
    totp: '没有保存：动态码不对或已经用过，请等下一个动态码。',
    locked: '没有保存：动态码错误次数过多，锁定 15 分钟。',
    saved: '账户已保存。',
    failed: '没有保存。请检查每一项：SWIFT / BIC 为 8 或 11 位，IBAN 校验位正确，原因不少于 4 字。',
  },
} as const

const FIELDS = ['accountName', 'bankName', 'accountNumber', 'swiftBic', 'currency', 'reason', 'totpCode'] as const
type Account = Record<Exclude<(typeof FIELDS)[number], 'reason' | 'totpCode'>, string>
// Not the approval dialog's field name: the page holds both, and a code must never go into the wrong form
const INPUT_NAME = { totpCode: 'accountTotpCode' } as const
const FIELD = 'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink'

export function ReceivingAccountPanel({ locale, canManage = true }: { readonly locale: string; readonly canManage?: boolean }) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const id = useId()
  const [account, setAccount] = useState<Account | null | 'loading' | 'error' | 'hidden'>(canManage ? 'loading' : 'hidden')
  const [result, setResult] = useState<'saved' | 'failed' | 'changed' | 'totp' | 'locked' | null>(null)
  const [version, setVersion] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/ops/wallet-metering/receiving-account', { headers: { Accept: 'application/json' } })
      if (response.status === 403) return setAccount('hidden')
      const body = response.ok ? ((await response.json()) as { account: Account | null; updatedAt: string | null }) : undefined
      setVersion(body?.updatedAt ?? null)
      setAccount(body ? body.account : 'error')
    } catch {
      setAccount('error')
    }
  }, [])

  useEffect(() => {
    if (canManage) void load()
  }, [canManage, load])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setResult(null)
    const form = event.currentTarget
    const { accountTotpCode, ...fields } = Object.fromEntries(new FormData(form))
    const response = await postOpsJson('/api/ops/wallet-metering/receiving-account', {
      ...fields,
      totpCode: accountTotpCode,
      updatedAt: version,
    })
    const changed = response.detailCode === 'ACCOUNT_CHANGED'
    // A new version remounts the form with what is stored now
    if (response.ok || changed) await load()
    else (form.elements.namedItem(INPUT_NAME.totpCode) as HTMLInputElement).value = ''
    const failure = response.detailCode === 'TOTP_LOCKED' ? 'locked' : response.detailCode === 'TOTP_MISMATCH' ? 'totp' : 'failed'
    setResult(response.ok ? 'saved' : changed ? 'changed' : failure)
    setSaving(false)
  }

  if (account === 'loading') return null
  if (account === 'hidden') {
    return (
      <section data-receiving-account-panel="" className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <h2 className="type-h2 text-ink">{copy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.adminOnly}</p>
      </section>
    )
  }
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
        <form key={version ?? ''} onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {account === null ? <p className="text-xs text-ink-muted md:col-span-2">{copy.unset}</p> : null}
          {FIELDS.map((name) => (
            <div key={name} className="min-w-0 space-y-1">
              <label htmlFor={`${id}-${name}`} className="block text-xs font-medium text-ink">
                {copy[name]}
              </label>
              <input
                id={`${id}-${name}`}
                name={name === 'totpCode' ? INPUT_NAME.totpCode : name}
                type="text"
                required
                maxLength={name === 'totpCode' ? 6 : name === 'reason' ? 500 : 200}
                inputMode={name === 'totpCode' ? 'numeric' : undefined}
                autoComplete={name === 'totpCode' ? 'one-time-code' : 'off'}
                spellCheck={false}
                defaultValue={name === 'reason' || name === 'totpCode' ? '' : (account?.[name] ?? '')}
                className={FIELD}
              />
            </div>
          ))}
          {result ? (
            <p
              role={result === 'saved' ? 'status' : 'alert'}
              className={`text-xs font-medium md:col-span-2 ${result === 'saved' ? 'text-ink' : 'text-danger'}`}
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
