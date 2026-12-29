'use client'

// A5-15: the free limits in force for this tenant; the member and storage limits can be changed with a reason.
import { type FormEvent, useId, useState } from 'react'
import type { OpsTenantLimits } from '@/server/ops-tenant-limits'
import { type LimitChangeView, limitChangeText, sizeText } from './limit-change'

const COPY = {
  en: {
    heading: 'Free limits in force',
    members: 'Members',
    used: '{n} active',
    sites: 'Sites',
    customDomains: 'Custom domains',
    storageBytes: 'Storage',
    storageUsed: '{n} used',
    newStorage: 'New storage limit in GB (1 to 1024, empty for the default)',
    saveStorage: 'Change storage limit',
    savedStorage: 'Storage limit changed.',
    belowUse: 'Below what is used ({n}): the merchant cannot upload until files are deleted. Nothing is removed.',
    belowMembers: 'Below the active members ({n}): nobody new can join until there is room. Nobody is removed.',
    changes: 'Member and storage limit changes',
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
    storageBytes: '存储空间',
    storageUsed: '已用 {n}',
    newStorage: '新的存储上限，单位 GB（1 至 1024，留空恢复默认）',
    saveStorage: '修改存储上限',
    savedStorage: '存储上限已修改。',
    belowUse: '低于已用量（{n}）：商户删除部分文件前无法再上传。不会删除任何文件。',
    belowMembers: '低于在任成员数（{n}）：名额空出前不能再加入新成员。不会移除任何人。',
    changes: '成员与存储上限的修改记录',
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

const GB = 1024 ** 3
// what an empty field stands for, as the server applies it
const DEFAULT_MEMBERS = 10
const DEFAULT_STORAGE_BYTES = 10 * GB

export function TenantLimits({
  tenantId,
  locale,
  limits,
  canChange,
  storageUsedBytes,
  changes,
}: {
  readonly tenantId: string
  readonly locale: string
  readonly limits: OpsTenantLimits
  readonly canChange: boolean
  readonly storageUsedBytes?: string
  readonly changes?: readonly (LimitChangeView & { readonly id: string; readonly at: string })[]
}) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<'saved' | 'failed' | null>(null)

  const [storageOutcome, setStorageOutcome] = useState<'saved' | 'failed' | null>(null)
  const [newStorage, setNewStorage] = useState('')
  const [newMembers, setNewMembers] = useState('')
  // an empty field saves the default, so it is compared as the default
  const belowUse = storageUsedBytes !== undefined && (newStorage === '' ? DEFAULT_STORAGE_BYTES : Number(newStorage) * GB) < Number(storageUsedBytes)
  const belowMembers = (newMembers === '' ? DEFAULT_MEMBERS : Number(newMembers)) < limits.members.used

  async function send(event: FormEvent<HTMLFormElement>, path: string, field: string, done: (result: 'saved' | 'failed' | null) => void) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = String(form.get(field) ?? '').trim()
    setBusy(true)
    done(null)
    try {
      const response = await fetch(`/api/ops/tenants/${encodeURIComponent(tenantId)}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ [field]: value === '' ? null : Number(value), reason: String(form.get('reason') ?? '') }),
      })
      done(response.ok ? 'saved' : 'failed')
      // read the limits in force again
      if (response.ok) window.location.reload()
    } catch {
      done('failed')
    } finally {
      setBusy(false)
    }
  }

  const used = {
    members: t.used.replace('{n}', String(limits.members.used)),
    storageBytes: storageUsedBytes === undefined ? null : t.storageUsed.replace('{n}', sizeText(storageUsedBytes)),
  } as Readonly<Record<string, string | null>>
  const rows = (['members', 'sites', 'customDomains', 'storageBytes', 'monthlyPageviews'] as const).map((key) => ({
    key,
    value: key === 'storageBytes' ? sizeText(limits.storageBytes.limit) : (limits[key].limit ?? t.none),
    note: [limits[key].own ? t.own : t.standard, used[key]].filter(Boolean).join(' · '),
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
      {changes?.length ? (
        <div data-limit-changes="">
          <h3 className="text-sm font-semibold text-ink">{t.changes}</h3>
          <ul className="mt-1 space-y-1 text-sm text-ink [overflow-wrap:anywhere]">
            {changes.map((change) => (
              <li key={change.id}>
                {change.at} · {limitChangeText(locale, change)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {canChange ? (
        <>
          <form onSubmit={(event) => send(event, 'member-limit', 'memberLimit', setOutcome)} className="grid max-w-xl grid-cols-1 gap-3">
            <label className="grid gap-1 text-sm text-ink">
              {t.newLimit}
              <input
                name="memberLimit"
                type="number"
                min={1}
                max={1000}
                step={1}
                value={newMembers}
                onChange={(event) => setNewMembers(event.target.value)}
                aria-describedby={belowMembers ? `${id}-members-below` : undefined}
                className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3"
              />
            </label>
            {belowMembers ? (
              <p id={`${id}-members-below`} data-member-warning="" className="text-sm font-medium text-danger">
                {t.belowMembers.replace('{n}', String(limits.members.used))}
              </p>
            ) : null}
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
          <form
            data-limit-form="storage"
            onSubmit={(event) => send(event, 'storage-limit', 'storageLimitGb', setStorageOutcome)}
            className="grid max-w-xl grid-cols-1 gap-3 border-t border-line pt-4"
          >
            <label className="grid gap-1 text-sm text-ink">
              {t.newStorage}
              <input
                name="storageLimitGb"
                type="number"
                min={1}
                max={1024}
                step={1}
                value={newStorage}
                onChange={(event) => setNewStorage(event.target.value)}
                aria-describedby={belowUse ? `${id}-below` : undefined}
                className="min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3"
              />
            </label>
            {belowUse ? (
              <p id={`${id}-below`} data-storage-warning="" className="text-sm font-medium text-danger">
                {t.belowUse.replace('{n}', sizeText(storageUsedBytes ?? '0'))}
              </p>
            ) : null}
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
              {t.saveStorage}
            </button>
            <p role="status" className="text-sm text-ink">
              {storageOutcome === 'saved' ? t.savedStorage : storageOutcome === 'failed' ? t.failed : ''}
            </p>
          </form>
        </>
      ) : (
        <p className="text-sm text-ink-muted">{t.forbidden}</p>
      )}
    </section>
  )
}
