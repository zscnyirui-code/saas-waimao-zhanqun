'use client'

// /marketing/posts: write, edit and withdraw post drafts. Drafts are never sent from here.
import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

const PLATFORMS = {
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  LINKEDIN: 'LinkedIn',
  PINTEREST: 'Pinterest',
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  X: 'X',
  THREADS: 'Threads',
} as const

const COPY = {
  'zh-CN': {
    heading: '帖子',
    notPosting: '本平台还没有配置发帖服务商：这里的草稿不会被发布，填了计划时间也不会。',
    newDraft: '新草稿',
    editDraft: '修改草稿',
    platform: '平台',
    body: '内容（最多 5000 字）',
    plannedAt: '计划时间（选填，仅作记录）',
    create: '保存草稿',
    save: '保存修改',
    cancel: '取消修改',
    edit: '修改',
    withdraw: '撤回',
    drafts: '草稿',
    withdrawn: '已撤回',
    empty: '还没有草稿。',
    planned: '计划时间：',
    saved: '已保存。',
    withdrawnNote: '已撤回。',
    forbidden: '你的角色不能查看或修改帖子草稿。请联系工作区所有者。',
    failed: '操作没有完成，请重试。',
    invalid: '请填写内容（不超过 5000 字）。',
  },
  en: {
    heading: 'Posts',
    notPosting: 'No publishing provider is configured on this platform: drafts here are not posted, even with a planned time.',
    newDraft: 'New draft',
    editDraft: 'Edit draft',
    platform: 'Platform',
    body: 'Text (up to 5000 characters)',
    plannedAt: 'Planned time (optional, for your reference only)',
    create: 'Save draft',
    save: 'Save changes',
    cancel: 'Cancel editing',
    edit: 'Edit',
    withdraw: 'Withdraw',
    drafts: 'Drafts',
    withdrawn: 'Withdrawn',
    empty: 'No draft yet.',
    planned: 'Planned: ',
    saved: 'Saved.',
    withdrawnNote: 'Withdrawn.',
    forbidden: 'Your role cannot view or change post drafts. Ask a workspace owner.',
    failed: 'That did not go through. Try again.',
    invalid: 'Enter the text (at most 5000 characters).',
  },
} as const

interface Draft {
  id: string
  platform: keyof typeof PLATFORMS
  body: string
  plannedAt: string | null
  status: 'DRAFT' | 'WITHDRAWN'
}

const EMPTY = { id: '', platform: 'LINKEDIN', body: '', plannedAt: '' }
const API = '/api/merchant/social-post-drafts'

/** ISO time → the value a datetime-local field shows in this browser */
const toLocalField = (iso: string) => new Date(Date.parse(iso) - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

export function PostDrafts({ locale }: { locale: EnabledAdminLocale }) {
  const t = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [data, setData] = useState<{ drafts: Draft[]; counts: { DRAFT: number; WITHDRAWN: number } } | null>(null)
  const [refused, setRefused] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [note, setNote] = useState<'saved' | 'withdrawnNote' | 'failed' | 'invalid' | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const res = await fetch(API, { cache: 'no-store' }).catch(() => null)
    if (res?.status === 403) return setRefused(true)
    if (!res?.ok) return setNote('failed')
    setData(await res.json())
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load()
  }, [])

  async function send(url: string, method: string, body: unknown, done: 'saved' | 'withdrawnNote') {
    setBusy(true)
    setNote(null)
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    if (res?.ok) {
      // a withdrawal must not wipe what is being written, unless that very draft was withdrawn
      setForm((prev) => (done === 'saved' || url === `${API}/${prev.id}` ? EMPTY : prev))
      await load()
      setNote(done)
    } else {
      setNote(res?.status === 400 ? 'invalid' : 'failed')
    }
    setBusy(false)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const body = { platform: form.platform, body: form.body, plannedAt: form.plannedAt ? new Date(form.plannedAt).toISOString() : null }
    void send(form.id ? `${API}/${form.id}` : API, form.id ? 'PUT' : 'POST', body, 'saved')
  }

  if (refused) {
    return (
      <div className="space-y-3">
        <h1 className="type-h1 text-ink">{t.heading}</h1>
        <p role="alert" className="type-body text-ink-muted">
          {t.forbidden}
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <h1 className="type-h1 text-ink">{t.heading}</h1>
      <p className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-2.5 type-body text-warn">{t.notPosting}</p>

      <form onSubmit={submit} className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h3 text-ink">{form.id ? t.editDraft : t.newDraft}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="draft-platform" className="type-caption text-ink-muted">
              {t.platform}
            </label>
            <select
              id="draft-platform"
              className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 type-body text-ink"
              value={form.platform}
              onChange={(e) => setForm((prev) => ({ ...prev, platform: e.target.value }))}
            >
              {Object.entries(PLATFORMS).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="draft-planned" className="type-caption text-ink-muted">
              {t.plannedAt}
            </label>
            <Input
              id="draft-planned"
              type="datetime-local"
              value={form.plannedAt}
              onChange={(e) => setForm((prev) => ({ ...prev, plannedAt: e.target.value }))}
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="draft-body" className="type-caption text-ink-muted">
            {t.body}
          </label>
          <Textarea
            id="draft-body"
            rows={4}
            required
            maxLength={5000}
            value={form.body}
            onChange={(e) => setForm((prev) => ({ ...prev, body: e.target.value }))}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!data || busy}>
            {form.id ? t.save : t.create}
          </Button>
          {form.id ? (
            <Button type="button" variant="outline" onClick={() => setForm(EMPTY)}>
              {t.cancel}
            </Button>
          ) : null}
          <p role="status" className="type-body text-ink-muted">
            {note ? t[note] : null}
          </p>
        </div>
      </form>

      {data ? (
        <section className="space-y-3">
          <p data-draft-counts="" className="type-body-strong text-ink">
            {t.drafts} {data.counts.DRAFT} · {t.withdrawn} {data.counts.WITHDRAWN}
          </p>
          {data.drafts.length === 0 ? <p className="type-body text-ink-muted">{t.empty}</p> : null}
          <ul className="space-y-3">
            {data.drafts.map((draft) => (
              <li
                key={draft.id}
                data-draft-status={draft.status}
                className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
              >
                <p className="type-caption text-ink-muted">
                  {PLATFORMS[draft.platform]} · {draft.status === 'DRAFT' ? t.drafts : t.withdrawn}
                  {draft.plannedAt ? ` · ${t.planned}${new Date(draft.plannedAt).toLocaleString(locale)}` : ''}
                </p>
                <p className="whitespace-pre-wrap break-words type-body text-ink">{draft.body}</p>
                {draft.status === 'DRAFT' ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setForm({ ...draft, plannedAt: draft.plannedAt ? toLocalField(draft.plannedAt) : '' })}
                    >
                      {t.edit}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void send(`${API}/${draft.id}`, 'PUT', { status: 'WITHDRAWN' }, 'withdrawnNote')}
                    >
                      {t.withdraw}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
