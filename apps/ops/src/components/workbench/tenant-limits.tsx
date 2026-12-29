'use client'

// A5-15: the free limits in force for this tenant; the member limit can be changed with a reason.
import { type FormEvent, useId, useState } from 'react'
import type { OpsTenantLimits } from '@/server/ops-tenant-limits'

const COPY = {
  en: {
    heading: 'Free limits in force',
    members: 'Members',
    used: '{n} active',
    sites: 'Sites',
    customDomains: 'Custom domains',
    storageBytes: 'Storage (bytes)',
    monthlyPageviews: 'Page views per month',
    own: 'set for this tenant',
    standard: 'platform default',
    none: 'No limit set',
    newLimit: 'New member limit (1 to 1000, empty for the default)',
    reason: 'Reason (kept in the staff record, not shown to the merchant)',
    save: 'Change member limit',
    saved: 'Member limit changed.',
    failed: 'Not changed. Check the number and the reason (at least 4 characters).',
    forbidden: 'Your role may not change this limit.',
  },
  'zh-CN': {
    heading: '生效中的免费上限',
    members: '成员数',
    used: '在任 {n} 人',
    sites: '站点数',
    customDomains: '自有域名数',
    storageBytes: '存储（字节）',
    monthlyPageviews: '每月页面浏览量',
    own: '本租户单独设置',
    standard: '平台默认',
    none: '未设上限',
    newLimit: '新的成员上限（1 至 1000，留空恢复默认）',
    reason: '原因（记在员工操作记录里，商户看不到）',
    save: '修改成员上限',
    saved: '成员上限已修改。',
    failed: '未修改。请检查数字和原因（至少 4 个字）。',
    forbidden: '你的角色不能修改这个上限。',
  },
} as const

export function TenantLimits({
  tenantId,
  locale,
  limits,
  canChange,
}: {
  readonly tenantId: string
  readonly locale: string
  readonly limits: OpsTenantLimits
  readonly canChange: boolean
}) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<'saved' | 'failed' | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = String(form.get('memberLimit') ?? '').trim()
    setBusy(true)
    setOutcome(null)
    try {
      const response = await fetch(`/api/ops/tenants/${encodeURIComponent(tenantId)}/member-limit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memberLimit: value === '' ? null : Number(value), reason: String(form.get('reason') ?? '') }),
      })
      setOutcome(response.ok ? 'saved' : 'failed')
      // read the limits in force again
      if (response.ok) window.location.reload()
    } catch {
      setOutcome('failed')
    } finally {
      setBusy(false)
    }
  }

  const rows = (['members', 'sites', 'customDomains', 'storageBytes', 'monthlyPageviews'] as const).map((key) => ({
    key,
    value: limits[key].limit ?? t.none,
    note: [limits[key].own ? t.own : t.standard, key === 'members' ? t.used.replace('{n}', String(limits.members.used)) : null].filter(Boolean).join(' · '),
  }))

  return (
    <section aria-labelledby={`${id}-h`} className="mt-6 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5">
      <h2 id={`${id}-h`} className="text-base font-semibold text-ink">
        {t.heading}
      </h2>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {rows.map((row) => (
          <div key={row.key} data-limit={row.key}>
            <dt className="text-xs text-ink-muted">{t[row.key]}</dt>
            <dd className="text-sm font-medium text-ink tabular-nums">{row.value}</dd>
            {limits[row.key].limit === null ? null : <dd className="text-xs text-ink-muted">{row.note}</dd>}
          </div>
        ))}
      </dl>
      {canChange ? (
        <form onSubmit={submit} className="grid max-w-xl grid-cols-1 gap-3">
          <label className="grid gap-1 text-sm text-ink">
            {t.newLimit}
            <input
              name="memberLimit"
              type="number"
              min={1}
              max={1000}
              step={1}
              className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3"
            />
          </label>
          <label className="grid gap-1 text-sm text-ink">
            {t.reason}
            <input
              name="reason"
              required
              minLength={4}
              maxLength={500}
              className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 justify-self-start rounded-[var(--radius-control)] border border-line-strong px-4 text-sm font-medium text-ink"
          >
            {t.save}
          </button>
          <p role="status" className="text-sm text-ink">
            {outcome === 'saved' ? t.saved : outcome === 'failed' ? t.failed : ''}
          </p>
        </form>
      ) : (
        <p className="text-sm text-ink-muted">{t.forbidden}</p>
      )}
    </section>
  )
}
