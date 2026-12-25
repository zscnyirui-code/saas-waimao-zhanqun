'use client'

import { type FormEvent, type ReactNode, useRef, useState } from 'react'
import en from './intake.en.json'
import zhCN from './intake.zh-CN.json'

const CARD = 'min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const INPUT = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink'
const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: 控件由调用处作为子元素放进 label
    <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
      <span>{label}</span>
      {children}
    </label>
  )
}

// 展开后才渲染表单：收起时页面里不带商户名单
function Panel({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <details className={CARD} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer py-2 text-base font-semibold text-ink">{title}</summary>
      {open ? children : null}
    </details>
  )
}

const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ))

export function NoticeIntake({ locale, tenants }: { locale: string; tenants: readonly { id: string; name: string }[] }) {
  const c = locale === 'en' ? en : zhCN
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  // 同一次提交重试时沿用同一个编号，避免重复登记
  const key = useRef('')

  const submit = async (event: FormEvent<HTMLFormElement>, kind: 'notice' | 'letter') => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const values: Record<string, unknown> = Object.fromEntries(formData)
    if (kind === 'letter') {
      values.requestedDataScopes = formData.getAll('requestedDataScopes').filter((v): v is string => typeof v === 'string')
    }
    key.current ||= crypto.randomUUID()
    setBusy(true)
    setMessage(c.saving)
    try {
      const res = await fetch('/api/ops/notice-authority/intake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, kind, id: key.current }),
      })
      // 上面的列表在载入时取数，整页重载让新记录出现
      if (res.ok) return window.location.reload()
      setMessage(res.status === 403 ? c.forbidden : c.failed)
    } catch {
      setMessage(c.failed)
    }
    setBusy(false)
  }

  const common = (
    <>
      <Field label={c.tenant}>
        <select name="tenantId" defaultValue="" className={INPUT}>
          <option value="">{c.noTenant}</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label={c.reason}>
        <input name="reason" required minLength={4} maxLength={500} className={INPUT} />
      </Field>
    </>
  )

  return (
    <div data-notice-intake="true" className="mt-6 min-w-0 space-y-4">
      <p role="status" aria-live="polite" className="text-sm font-medium text-ink">
        {message}
      </p>

      <Panel title={c.newNotice}>
        <form data-intake="notice" className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e, 'notice')}>
          <Field label={c.category}>
            <select name="category" className={INPUT}>
              {options(c.categories)}
            </select>
          </Field>
          <Field label={c.targetUrl}>
            <input name="targetUrl" type="url" required maxLength={2048} className={INPUT} />
          </Field>
          <Field label={c.reporterName}>
            <input name="reporterName" maxLength={200} className={INPUT} />
          </Field>
          <Field label={c.reporterEmail}>
            <input name="reporterEmail" type="email" maxLength={320} className={INPUT} />
          </Field>
          <div className="min-w-0 sm:col-span-2">
            <Field label={c.description}>
              <textarea name="description" rows={3} required maxLength={10000} className={INPUT} />
            </Field>
          </div>
          {common}
          <div className="sm:col-span-2">
            <button type="submit" disabled={busy} className={BUTTON}>
              {c.registerNotice}
            </button>
          </div>
        </form>
      </Panel>

      <Panel title={c.newLetter}>
        <form data-intake="letter" className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e, 'letter')}>
          <Field label={c.authority}>
            <input name="authority" required minLength={2} maxLength={300} className={INPUT} />
          </Field>
          <Field label={c.jurisdiction}>
            <input name="jurisdiction" required pattern="[A-Za-z]{2}" maxLength={2} className={INPUT} />
          </Field>
          <Field label={c.requestType}>
            <select name="requestType" className={INPUT}>
              {options(c.types)}
            </select>
          </Field>
          <Field label={c.receivedVia}>
            <select name="receivedVia" className={INPUT}>
              {options(c.channels)}
            </select>
          </Field>
          <Field label={c.referenceNo}>
            <input name="referenceNo" maxLength={200} className={INPUT} />
          </Field>
          <Field label={c.dueDate}>
            <input name="dueDate" type="date" className={INPUT} />
          </Field>
          <fieldset className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 sm:col-span-2">
            <legend className="px-1 text-xs font-medium text-ink-muted">{c.requestedScopes}</legend>
            <div className="flex flex-wrap gap-4">
              {Object.entries(c.scopes).map(([scopeKey, scopeLabel]) => (
                <label key={scopeKey} className="inline-flex min-h-11 items-center gap-2 text-xs text-ink">
                  <input type="checkbox" name="requestedDataScopes" value={scopeKey} className="size-4 accent-brand" />
                  <span>{scopeLabel}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="min-w-0 sm:col-span-2">
            <Field label={c.summary}>
              <textarea name="summary" rows={3} required maxLength={4000} className={INPUT} />
            </Field>
          </div>
          {common}
          <label className="flex min-h-11 items-center gap-2 text-sm text-ink sm:col-span-2">
            <input name="notificationProhibited" type="checkbox" />
            <span>{c.gag}</span>
          </label>
          <div className="sm:col-span-2">
            <button type="submit" disabled={busy} className={BUTTON}>
              {c.registerLetter}
            </button>
          </div>
        </form>
      </Panel>
    </div>
  )
}
