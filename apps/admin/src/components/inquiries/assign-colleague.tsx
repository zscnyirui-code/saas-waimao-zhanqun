'use client'

// 把询盘分给同事（手机详情与桌面收件箱共用）。名单复用分配规则页的接口，点了才取；只有老板和管理员能分。
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'

const COPY = {
  en: {
    label: 'Assign to a colleague',
    choose: 'Choose a team member',
    assign: 'Assign',
    done: 'Assigned to',
    denied: 'Only an owner or admin can assign an inquiry to a colleague.',
    failed: 'Not assigned. Try again.',
    handoff: "Hand this customer over (customer's Handoff)",
  },
  'zh-CN': {
    label: '分给同事',
    choose: '选择团队成员',
    assign: '分配',
    done: '已分给',
    denied: '只有老板或管理员可以把询盘分给同事。',
    failed: '没有分配成功，请重试。',
    handoff: '移交这个客户（客户的“移交”）',
  },
} as const

interface Member {
  readonly userId: string
  readonly displayName: string
  readonly role: string
}

export function AssignColleague({
  inquiryId,
  locale,
  onAssigned,
  mayAssign = true,
  customer = null,
}: {
  inquiryId: string
  locale: string
  /** false: only an owner or admin assigns, so the control is not offered */
  mayAssign?: boolean
  /** the inquiry's customer, whose Handoff the member can use instead */
  customer?: { readonly company: string | null } | null
  onAssigned: (inquiry: { assigneeId?: string; assigneeName?: string | null; status?: string }, message: string) => void
}) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const selectId = useId()
  const [members, setMembers] = useState<readonly Member[] | 'denied' | null>(null)
  const [userId, setUserId] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null)

  async function load() {
    try {
      const res = await fetch('/api/merchant/inquiry-rules', { mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) return setNote({ text: t.failed, failed: true })
      const data = (await res.json()) as { role?: string; members?: Member[] }
      setNote(null)
      // only colleagues who can answer an inquiry are offered; the server refuses the rest
      setMembers(
        data.role === 'owner' || data.role === 'admin'
          ? (data.members ?? []).filter((m) => ['OWNER', 'ADMIN', 'SALES'].includes(m.role.toUpperCase()))
          : 'denied',
      )
    } catch {
      setNote({ text: t.failed, failed: true })
    }
  }

  async function assign() {
    if (busy || !userId || !Array.isArray(members)) return
    setBusy(true)
    setNote(null)
    try {
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/assign`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigneeId: userId }),
      })
      if (!res.ok) return setNote({ text: res.status === 403 ? t.denied : t.failed, failed: true })
      const data = (await res.json()) as { inquiry?: { assigneeId?: string; assigneeName?: string | null; status?: string } }
      const message = `${t.done} ${members.find((m) => m.userId === userId)?.displayName ?? ''}`
      setNote({ text: message, failed: false })
      onAssigned(data.inquiry ?? { assigneeId: userId }, message)
    } catch {
      setNote({ text: t.failed, failed: true })
    } finally {
      setBusy(false)
    }
  }

  if (!mayAssign) {
    if (!customer) return null
    const query = customer.company ? `?company=${encodeURIComponent(customer.company)}` : ''
    return (
      <a data-customer-handoff="" href={`/customers/directory${query}`} className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
        {t.handoff}
      </a>
    )
  }

  return (
    <div data-assign-colleague="" className="space-y-1.5">
      {members === null ? (
        <Button type="button" variant="outline" data-action="show-colleagues" className="min-h-11 w-full" onClick={() => void load()}>
          {t.label}
        </Button>
      ) : members === 'denied' ? (
        <p className="rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 text-xs text-ink-muted">{t.denied}</p>
      ) : (
        <>
          <label htmlFor={selectId} className="block text-sm font-medium text-ink">
            {t.label}
          </label>
          <div className="flex gap-2">
            <select
              id={selectId}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
            >
              <option value="">{t.choose}</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="outline"
              data-action="assign-colleague"
              className="min-h-11"
              disabled={busy || !userId}
              onClick={() => void assign()}
            >
              {t.assign}
            </Button>
          </div>
        </>
      )}
      {note ? (
        <p role={note.failed ? 'alert' : 'status'} className={`text-sm ${note.failed ? 'text-danger' : 'text-ink-muted'}`}>
          {note.text}
        </p>
      ) : null}
    </div>
  )
}
