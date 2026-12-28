'use client'

// E2-05 / E2-08: the owner's receiving bank account. Only the last four characters ever come back from the server.
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import en from './payout-messages.en.json'
import zh from './payout-messages.zh-CN.json'

interface Account {
  id: string
  holderName: string
  bankName: string
  bankCountry: string
  swiftBic: string | null
  currency: string
  accountLast4: string
  status: 'PENDING' | 'ACTIVE'
  coolingOffUntilIso: string
  canActivate: boolean
  replaces: boolean
}

type Copy = typeof en
type LoadState = 'loading' | 'ready' | 'forbidden' | 'error'
type Notice = { tone: 'ok' | 'error'; key: keyof Copy } | null

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY', 'HKD', 'SGD', 'MYR', 'VND', 'JPY', 'AUD']
const REASONS: Record<string, keyof Copy> = {
  two_factor_required: 'twoFactorRequired',
  step_up_required: 'stepUpRequired',
  step_up_failed: 'stepUpFailed',
  step_up_locked: 'stepUpLocked',
  change_pending: 'changePending',
  cooling_off: 'coolingOff',
}
const FIELDS = [
  { name: 'holderName', required: true, maxLength: 200, autoComplete: 'off' },
  { name: 'bankName', required: true, maxLength: 200, autoComplete: 'off' },
  { name: 'bankCountry', required: true, maxLength: 2, autoComplete: 'off', pattern: '[A-Za-z]{2}' },
  { name: 'accountNumber', required: true, maxLength: 60, autoComplete: 'off' },
  { name: 'swiftBic', required: false, maxLength: 16, autoComplete: 'off' },
  { name: 'bankAddress', required: false, maxLength: 300, autoComplete: 'off' },
] as const

const card = 'rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]'
const input = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink aria-[invalid=true]:border-danger'

export function PayoutAccountPanel({ locale }: { locale: EnabledAdminLocale }) {
  const copy: Copy = locale === 'en' ? en : zh
  const [state, setState] = useState<LoadState>('loading')
  const [accounts, setAccounts] = useState<readonly Account[]>([])
  const [notice, setNotice] = useState<Notice>(null)
  const [badField, setBadField] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setState('loading')
    const res = await fetch('/api/merchant/payout-accounts', { headers: { Accept: 'application/json' } }).catch(() => null)
    if (res?.status === 403) return setState('forbidden')
    if (!res?.ok) return setState('error')
    const list = ((await res.json().catch(() => ({}))) as { accounts?: Account[] }).accounts
    if (!Array.isArray(list)) return setState('error')
    setAccounts(list)
    setState('ready')
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const send = async (url: string, body: unknown, done: keyof Copy, code?: string) => {
    setBusy(true)
    setNotice(null)
    setBadField(null)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(code ? { 'x-step-up-code': code } : {}) },
      body: JSON.stringify(body),
    }).catch(() => null)
    const reply = res ? ((await res.json().catch(() => ({}))) as { accounts?: Account[]; reason?: string; field?: string; code?: string }) : {}
    setBusy(false)
    if (res?.ok && reply.accounts) {
      setAccounts(reply.accounts)
      setNotice({ tone: 'ok', key: done })
      return true
    }
    setBadField(reply.field ?? null)
    setNotice({ tone: 'error', key: REASONS[reply.reason ?? ''] ?? (reply.code === 'invalid_input' ? 'invalid' : 'failed') })
    return false
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const { code, ...values } = Object.fromEntries(new FormData(form)) as Record<string, string>
    if (await send('/api/merchant/payout-accounts', values, 'saved', code?.trim())) form.reset()
  }

  const time = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

  return (
    <section id="payout-account" aria-labelledby="payout-account-heading" data-payout-state={state} className={`${card} min-w-0 space-y-4`}>
      <div className="space-y-1.5">
        <h2 id="payout-account-heading" className="type-h2 text-ink">
          {copy.heading}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.description}</p>
      </div>

      {state === 'loading' ? <p className="type-body text-ink-muted">{copy.loading}</p> : null}
      {state === 'forbidden' ? <p className="type-body text-ink-muted">{copy.ownerOnly}</p> : null}
      {state === 'error' ? (
        <div role="alert" className="space-y-2">
          <p className="type-body text-danger">{copy.loadFailed}</p>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>
            {copy.retry}
          </Button>
        </div>
      ) : null}

      {state === 'ready' ? (
        <>
          {accounts.length === 0 ? <p className="type-body text-ink">{copy.none}</p> : null}
          <ul className="space-y-3">
            {accounts.map((account) => (
              <li
                key={account.id}
                data-payout-account={account.status}
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
              >
                <p className="flex flex-wrap items-center gap-2">
                  <span className="type-body-strong text-ink [overflow-wrap:anywhere]">
                    {account.bankName} ({account.bankCountry}) · {account.currency} · •••• {account.accountLast4}
                  </span>
                  <span
                    className={`rounded-[var(--radius-pill)] px-2 py-0.5 type-caption font-semibold ${account.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}
                  >
                    {account.status === 'ACTIVE' ? copy.active : copy.pending}
                  </span>
                </p>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {account.holderName}
                  {account.swiftBic ? ` · ${account.swiftBic}` : ''}
                </p>
                {account.status === 'PENDING' ? (
                  <>
                    <p className="type-caption text-ink [overflow-wrap:anywhere]">
                      {account.canActivate ? copy.pendingReady : copy.pendingUntil.replace('{time}', time(account.coolingOffUntilIso))}
                      {account.replaces ? ` ${copy.replaceNote}` : ''}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {account.canActivate ? (
                        <Button
                          type="button"
                          className="min-h-11"
                          disabled={busy}
                          onClick={() => void send(`/api/merchant/payout-accounts/${account.id}`, { action: 'activate' }, 'activated')}
                        >
                          {copy.activate}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={busy}
                        onClick={() => void send(`/api/merchant/payout-accounts/${account.id}`, { action: 'cancel' }, 'cancelled')}
                      >
                        {copy.cancel}
                      </Button>
                    </div>
                  </>
                ) : null}
              </li>
            ))}
          </ul>

          <form method="post" aria-labelledby="payout-add-heading" onSubmit={(e) => void submit(e)} className="space-y-4 border-t border-line pt-4">
            <div className="space-y-1">
              <h3 id="payout-add-heading" className="type-body-strong text-ink">
                {copy.addHeading}
              </h3>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.addHint}</p>
              <p data-payout-two-factor="" className="type-caption text-ink [overflow-wrap:anywhere]">
                {copy.needsTwoFactor}{' '}
                <Link href="/settings/two-factor" className="inline-flex min-h-11 items-center underline">
                  {copy.twoFactorLink}
                </Link>
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {FIELDS.map(({ name, ...attributes }) => (
                <label key={name} className="block min-w-0 space-y-1.5 type-body-strong text-ink">
                  <span className="block">{copy[name]}</span>
                  <input name={name} type="text" spellCheck={false} aria-invalid={badField === name} {...attributes} className={input} />
                </label>
              ))}
              <label className="block min-w-0 space-y-1.5 type-body-strong text-ink">
                <span className="block">{copy.currency}</span>
                <select name="currency" defaultValue="USD" className={input}>
                  {CURRENCIES.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor="payout-account-code" className="block min-w-0 space-y-1.5 type-body-strong text-ink">
                <span className="block">{copy.code}</span>
                <OneTimeCodeInput id="payout-account-code" name="code" autoComplete="one-time-code" />
              </label>
            </div>
            <Button type="submit" className="min-h-11" disabled={busy}>
              {busy ? copy.saving : copy.submit}
            </Button>
          </form>
        </>
      ) : null}

      {notice ? (
        <div role={notice.tone === 'ok' ? 'status' : 'alert'} data-payout-notice={notice.key} className="space-y-2">
          <p className={`type-body ${notice.tone === 'ok' ? 'text-ok' : 'text-danger'}`}>{copy[notice.key]}</p>
          {notice.key === 'twoFactorRequired' ? (
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/two-factor">{copy.twoFactorLink}</Link>
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
