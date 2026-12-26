'use client'

import { type FormEvent, useEffect, useState } from 'react'
import type { OpsHelpArticle } from '@/server/ops-help-articles'

const COPY = {
  en: {
    title: 'Help centre articles',
    intro:
      'A published article is shown in merchants’ help page and in the public help centre on the website, where any visitor can read it. Saving a published article changes what they read. An article named payments, domain-email or social-push replaces the website’s built-in guide of that name.',
    none: 'No help article has been written yet.',
    newArticle: 'New article',
    editArticle: 'Edit article',
    slug: 'Short name (lower-case letters, digits and hyphens)',
    locale: 'Language',
    context: 'Merchant task',
    heading: 'Title',
    body: 'Text',
    save: 'Save',
    cancel: 'Cancel',
    edit: 'Edit',
    publish: 'Publish',
    unpublish: 'Unpublish',
    published: 'Published',
    draft: 'Draft',
    conflict: 'Not saved: an article with this short name and language already exists, or it changed meanwhile. Reload and check.',
    invalid: 'Not saved: check that every field is filled and the short name uses only lower-case letters, digits and hyphens.',
    failed: 'The server did not confirm. Reload and check.',
    locales: { en: 'English', 'zh-CN': 'Chinese (Simplified)' },
    tasks: {
      'task:account_support': 'Account and support',
      'task:edit_site': 'Editing the website',
      'task:bind_domain': 'Connecting a domain',
      'task:publish_site': 'Publishing the website',
      'task:manage_products': 'Products',
      'task:manage_inquiries': 'Inquiries',
      'task:connect_payments': 'Payments',
      'task:connect_social': 'Social media',
      'wizard:FACTS': 'Setup wizard: company facts',
    },
  },
  'zh-CN': {
    title: '帮助中心文章',
    intro:
      '文章只有在“已发布”时才会出现在官网公开帮助中心和商户的帮助页面，任何访客都能读到。保存已发布的文章会立即改变他们看到的内容。短名称为 payments、domain-email 或 social-push 的文章会替换官网自带的同名指南。',
    none: '还没有任何帮助文章。',
    newArticle: '新建文章',
    editArticle: '修改文章',
    slug: '短名称（小写字母、数字和连字符）',
    locale: '语言',
    context: '对应商户任务',
    heading: '标题',
    body: '正文',
    save: '保存',
    cancel: '取消',
    edit: '修改',
    publish: '发布',
    unpublish: '撤回发布',
    published: '已发布',
    draft: '草稿',
    conflict: '未保存：同一短名称和语言的文章已存在，或它刚被别人改过。请刷新后核对。',
    invalid: '未保存：请确认每一项都已填写，且短名称只含小写字母、数字和连字符。',
    failed: '服务器没有确认本次操作，请刷新后核对。',
    locales: { en: '英语', 'zh-CN': '简体中文' },
    tasks: {
      'task:account_support': '账户与支持',
      'task:edit_site': '修改网站',
      'task:bind_domain': '绑定域名',
      'task:publish_site': '发布网站',
      'task:manage_products': '产品',
      'task:manage_inquiries': '询盘',
      'task:connect_payments': '收款',
      'task:connect_social': '社媒',
      'wizard:FACTS': '建站向导：公司事实',
    },
  },
} as const

const EMPTY = { slug: '', locale: 'en', context: 'task:account_support', title: '', bodyMd: '' }
const field = 'ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink'
const button =
  'ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink disabled:opacity-60'

export function HelpArticlesPanel({ locale }: { readonly locale: string }) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  const [data, setData] = useState<{ canWrite: boolean; articles: OpsHelpArticle[] } | null>(null)
  const [draft, setDraft] = useState(EMPTY)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function load() {
    const res = await fetch('/api/ops/help-articles', { cache: 'no-store' }).catch(() => null)
    if (res?.ok) setData(await res.json())
    else setError(copy.failed)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once
  useEffect(() => {
    void load()
  }, [])

  async function write(body: Record<string, string>): Promise<boolean> {
    setBusy(true)
    setError('')
    const res = await fetch('/api/ops/help-articles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (res?.ok) await load()
    else setError(res?.status === 409 ? copy.conflict : res?.status === 400 ? copy.invalid : copy.failed)
    setBusy(false)
    return Boolean(res?.ok)
  }

  function reset() {
    setDraft(EMPTY)
    setEditing(false)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (await write({ action: editing ? 'update' : 'create', ...draft })) reset()
  }

  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) => setDraft((old) => ({ ...old, [key]: event.target.value }))

  return (
    <section data-testid="help-articles" className="mb-5 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-base font-semibold text-ink">{copy.title}</h2>
      <p className="text-sm text-ink-muted">{copy.intro}</p>
      {data && data.articles.length === 0 ? <p className="text-sm text-ink-muted">{copy.none}</p> : null}
      <ul className="divide-y divide-line">
        {data?.articles.map((a) => (
          <li key={`${a.slug}:${a.locale}`} data-article={`${a.slug}:${a.locale}`} className="flex flex-wrap items-center gap-2 py-2">
            <span className="min-w-0 flex-1 text-sm text-ink [overflow-wrap:anywhere]">
              {a.title}
              <span className="block text-xs text-ink-muted">{`${a.slug} · ${a.locale} · ${a.status === 'PUBLISHED' ? copy.published : copy.draft}`}</span>
            </span>
            {data.canWrite ? (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => {
                    setDraft({ slug: a.slug, locale: a.locale, context: a.context, title: a.title, bodyMd: a.bodyMd })
                    setEditing(true)
                    setError('')
                  }}
                >
                  {copy.edit}
                </button>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => void write({ action: a.status === 'PUBLISHED' ? 'unpublish' : 'publish', slug: a.slug, locale: a.locale })}
                >
                  {a.status === 'PUBLISHED' ? copy.unpublish : copy.publish}
                </button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {data?.canWrite ? (
        <form onSubmit={submit} className="space-y-3 border-t border-line pt-3">
          <h3 className="text-sm font-semibold text-ink">{editing ? copy.editArticle : copy.newArticle}</h3>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="block min-w-0 text-xs font-medium text-ink-muted">
              {copy.slug}
              <input
                name="slug"
                required
                maxLength={80}
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                autoCapitalize="none"
                spellCheck={false}
                readOnly={editing}
                value={draft.slug}
                onChange={set('slug')}
                className={field}
              />
            </label>
            <label className="block min-w-0 text-xs font-medium text-ink-muted">
              {copy.locale}
              <select name="locale" disabled={editing} value={draft.locale} onChange={set('locale')} className={field}>
                {Object.entries(copy.locales).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 text-xs font-medium text-ink-muted">
              {copy.context}
              <select name="context" value={draft.context} onChange={set('context')} className={field}>
                {Object.entries(copy.tasks).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block text-xs font-medium text-ink-muted">
            {copy.heading}
            <input name="title" required maxLength={200} value={draft.title} onChange={set('title')} className={field} />
          </label>
          <label className="block text-xs font-medium text-ink-muted">
            {copy.body}
            <textarea name="bodyMd" required maxLength={20000} rows={6} value={draft.bodyMd} onChange={set('bodyMd')} className={field} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={button} disabled={busy}>
              {copy.save}
            </button>
            {editing ? (
              <button type="button" className={button} onClick={reset}>
                {copy.cancel}
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
    </section>
  )
}
