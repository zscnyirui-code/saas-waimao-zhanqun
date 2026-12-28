'use client'

// Adding and deactivating platform staff (platform administrators only). The new person's authenticator key is kept in
// this component's state only, and is gone once the page is left.

import { STAFF_ROLES } from '@platform/core'
import { type FormEvent, useId, useState } from 'react'
import { OneTimeCodeInput } from '../one-time-code-input'
import type { OpsStaffDirectoryEntry } from '../workbench/ops-live-client'

const URL_PATH = '/api/ops/staff/members'

const COPY = {
  en: {
    addTitle: 'Add a staff member',
    addHint:
      'Money actions need a second person. Use the address of that person; you will see their authenticator key once, so hand it over in person and do not keep a copy.',
    email: 'Work e-mail',
    name: 'Name',
    role: 'Role',
    roles: { PLATFORM_ADMIN: 'Platform administrator', OPERATIONS: 'Operations', SUPPORT: 'Support', FINANCE_OPS: 'Finance', REVIEWER: 'Reviewer' },
    reason: 'Reason (4-500 characters, written to the audit log)',
    code: 'Your authenticator code (6 digits)',
    add: 'Add staff member',
    keyTitle: 'Authenticator key, shown only now',
    keyHint: 'The new person adds this key to an authenticator app, then signs in with their e-mail and the code.',
    done: 'Reload the staff list',
    offTitle: 'Deactivate a staff member',
    who: 'Staff member',
    off: 'Deactivate',
    offDone: 'Deactivated: they can no longer sign in.',
    errors: {
      INVALID_EMAIL: 'Enter a valid e-mail address.',
      STAFF_EXISTS: 'This address already belongs to a staff member.',
      SAME_MAILBOX: 'This is the mailbox of an existing staff member. The second person needs their own.',
      MERCHANT_ACCOUNT: 'This address already has a merchant account or authenticator. Use a separate staff address.',
      INVALID_TOTP_FORMAT: 'Enter the 6-digit code.',
      TOTP_MISMATCH: 'That code did not match. Wait for the next one and try again.',
      TOTP_LOCKED: 'Too many wrong codes. Wait 15 minutes.',
      other: 'Not saved. Check the fields and try again.',
    },
  },
  'zh-CN': {
    addTitle: '添加员工',
    addHint: '资金操作需要第二个人。请填对方本人的邮箱；验证器密钥只显示这一次，请当面交给对方，不要自己留存。',
    email: '工作邮箱',
    name: '姓名',
    role: '角色',
    roles: { PLATFORM_ADMIN: '平台管理员', OPERATIONS: '运营', SUPPORT: '客服', FINANCE_OPS: '财务', REVIEWER: '审核员' },
    reason: '原因（4 至 500 字，写入审计日志）',
    code: '你的验证器动态码（6 位）',
    add: '添加员工',
    keyTitle: '验证器密钥，只显示这一次',
    keyHint: '对方把密钥加进验证器应用，再用邮箱和动态码登录。',
    done: '重新读取员工列表',
    offTitle: '停用员工',
    who: '员工',
    off: '停用',
    offDone: '已停用，对方无法再登录。',
    errors: {
      INVALID_EMAIL: '请填写有效的邮箱。',
      STAFF_EXISTS: '这个邮箱已经是员工账号。',
      SAME_MAILBOX: '这个邮箱和现有员工是同一个收件箱。第二个人要用本人的邮箱。',
      MERCHANT_ACCOUNT: '这个邮箱已经有商户账号或验证器，请换一个员工专用邮箱。',
      INVALID_TOTP_FORMAT: '请填写 6 位动态码。',
      TOTP_MISMATCH: '动态码不对，请等下一个再试。',
      TOTP_LOCKED: '错误次数过多，请 15 分钟后再试。',
      other: '没有保存。请检查填写内容后再试。',
    },
  },
} as const

type Copy = (typeof COPY)[keyof typeof COPY]

const FIELD = 'ui-interactive mt-1 min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink'
const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink disabled:opacity-50'
const LABEL = 'block min-w-0 text-xs font-medium text-ink-muted'
const CARD = 'min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]'

interface Saved {
  readonly detailCode?: string
  readonly member?: { readonly email: string }
  readonly authenticator?: { readonly key: string; readonly uri: string }
}

/** Posts one change with the fields of its form; the refusal stays next to that form */
function useStaffForm(copy: Copy, onSaved: (data: Saved, sent: Readonly<Record<string, FormDataEntryValue>>) => void) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    const form = event.currentTarget
    setSaving(true)
    setError('')
    const sent = Object.fromEntries(new FormData(form))
    try {
      const response = await fetch(URL_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(sent),
      })
      const data = (await response.json().catch(() => ({}))) as Saved
      if (response.ok) {
        form.reset()
        onSaved(data, sent)
      } else {
        setError(copy.errors[data.detailCode as keyof Copy['errors']] ?? copy.errors.other)
      }
    } catch {
      setError(copy.errors.other)
    }
    setSaving(false)
  }
  return { error, saving, submit }
}

function Confirmation({ copy, error }: { readonly copy: Copy; readonly error: string }) {
  const codeId = useId()
  return (
    <>
      <label className={LABEL}>
        {copy.reason}
        <input name="reason" required minLength={4} maxLength={500} autoComplete="off" className={FIELD} />
      </label>
      <div className="min-w-0">
        <label htmlFor={codeId} className={LABEL}>
          {copy.code}
        </label>
        <OneTimeCodeInput id={codeId} name="totpCode" required />
      </div>
      {error ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger md:col-span-2">
          {error}
        </p>
      ) : null}
    </>
  )
}

export function StaffAdminPanel({
  locale,
  selfId,
  directory,
}: {
  readonly locale: string
  readonly selfId: string
  readonly directory: readonly OpsStaffDirectoryEntry[]
}) {
  const copy: Copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [shown, setShown] = useState<{ readonly email: string; readonly key: string; readonly uri: string } | null>(null)
  const [deactivated, setDeactivated] = useState<readonly string[]>([])
  const [offDone, setOffDone] = useState(false)
  const add = useStaffForm(copy, (data) => {
    if (data.member && data.authenticator) setShown({ email: data.member.email, ...data.authenticator })
  })
  const off = useStaffForm(copy, (_data, sent) => {
    setDeactivated((done) => [...done, String(sent.targetStaffId)])
    setOffDone(true)
  })
  const others = directory.filter((entry) => entry.staffId !== selfId && !deactivated.includes(entry.staffId))

  return (
    <section data-staff-admin="" className="grid min-w-0 grid-cols-1 gap-4">
      <div className={CARD}>
        <h2 className="text-base font-semibold text-ink">{copy.addTitle}</h2>
        <p className="text-xs leading-5 text-ink-muted">{copy.addHint}</p>
        <form onSubmit={add.submit} aria-label={copy.addTitle} className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-2">
          <input type="hidden" name="action" value="add" />
          <label className={LABEL}>
            {copy.email}
            <input name="email" type="email" required maxLength={254} autoComplete="off" spellCheck={false} className={FIELD} />
          </label>
          <label className={LABEL}>
            {copy.name}
            <input name="displayName" required maxLength={80} autoComplete="off" className={FIELD} />
          </label>
          <label className={LABEL}>
            {copy.role}
            <select name="role" defaultValue="OPERATIONS" className={FIELD}>
              {STAFF_ROLES.map((role) => (
                <option key={role} value={role}>
                  {copy.roles[role]}
                </option>
              ))}
            </select>
          </label>
          <Confirmation copy={copy} error={add.error} />
          <button type="submit" disabled={add.saving} className={BUTTON}>
            {copy.add}
          </button>
        </form>
        {shown ? (
          <div
            role="status"
            data-staff-key=""
            className="space-y-2 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3 text-xs text-ink [overflow-wrap:anywhere]"
          >
            <p className="font-semibold">
              {copy.keyTitle} · {shown.email}
            </p>
            <p className="select-all font-mono text-sm">{shown.key}</p>
            <p className="select-all font-mono">{shown.uri}</p>
            <p>{copy.keyHint}</p>
            <a href="/staff" className="inline-flex min-h-11 items-center font-medium text-brand underline">
              {copy.done}
            </a>
          </div>
        ) : null}
      </div>

      {others.length > 0 ? (
        <div className={CARD}>
          <h2 className="text-base font-semibold text-ink">{copy.offTitle}</h2>
          <form
            onSubmit={(event) => {
              setOffDone(false)
              void off.submit(event)
            }}
            aria-label={copy.offTitle}
            className="grid min-w-0 grid-cols-1 items-end gap-3 md:grid-cols-2"
          >
            <input type="hidden" name="action" value="deactivate" />
            <label className={LABEL}>
              {copy.who}
              <select name="targetStaffId" required className={FIELD}>
                {others.map((entry) => (
                  <option key={entry.staffId} value={entry.staffId}>
                    {`${entry.displayName} · ${entry.email ?? ''} · ${(copy.roles as Record<string, string>)[entry.role] ?? entry.role}`}
                  </option>
                ))}
              </select>
            </label>
            <Confirmation copy={copy} error={off.error} />
            <button type="submit" disabled={off.saving} className={`${BUTTON} border-danger/40 text-danger`}>
              {copy.off}
            </button>
          </form>
        </div>
      ) : null}
      {offDone ? (
        <p role="status" className="text-xs font-medium text-ink">
          {copy.offDone}
        </p>
      ) : null}
    </section>
  )
}
