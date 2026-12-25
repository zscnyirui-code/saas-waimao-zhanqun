'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { PostConversion } from '@/server/social-post-conversion-pg'
import type en from './messages.en.json'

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

const card = 'rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5'

export function PostResults({ copy, posts }: { copy: typeof en; posts: PostConversion[] }) {
  const router = useRouter()
  const [note, setNote] = useState<'created' | 'invalid' | 'failed' | 'forbidden' | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState('')

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    setBusy(true)
    setNote(null)
    try {
      const res = await fetch('/api/analytics/social-posts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      })
      setNote(res.ok ? 'created' : res.status === 400 ? 'invalid' : res.status === 403 ? 'forbidden' : 'failed')
      if (res.ok) {
        form.reset()
        router.refresh()
      }
    } catch {
      setNote('failed')
    } finally {
      setBusy(false)
    }
  }

  function metric(post: PostConversion, value: string | null) {
    if (value !== null) return value
    if (post.source === 'LINK') return copy.notConnected
    return post.hasSnapshot ? copy.notProvided : copy.noSnapshot
  }

  return (
    <div className="max-w-5xl space-y-4">
      <form onSubmit={create} className={`${card} grid gap-3 md:grid-cols-[10rem_1fr_1fr_auto] md:items-end`}>
        <label className="grid gap-1 text-sm">
          {copy.platform}
          <select name="platform" defaultValue="LINKEDIN" className="h-11 min-w-0 rounded-md border border-line bg-surface px-3">
            {Object.entries(PLATFORMS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="post-title" className="grid min-w-0 gap-1 text-sm">
          {copy.name}
          <Input id="post-title" name="title" required maxLength={200} />
        </label>
        <label htmlFor="post-path" className="grid min-w-0 gap-1 text-sm">
          {copy.path}
          <Input id="post-path" name="targetPath" required defaultValue="/" maxLength={1024} pattern="/[^?#\s]*" />
        </label>
        <Button type="submit" disabled={busy}>
          {copy.create}
        </Button>
        <p role="status" className="text-sm text-ink-muted md:col-span-4">
          {note ? copy[note] : ''}
        </p>
      </form>

      {posts.length === 0 ? <p className="text-sm text-ink-muted">{copy.empty}</p> : null}
      <ul className="space-y-3">
        {posts.map((post) => (
          <li key={post.id} className={card}>
            <h2 className="text-base font-medium break-words">
              {post.title} <span className="text-sm text-ink-muted">· {PLATFORMS[post.platform as keyof typeof PLATFORMS]}</span>
            </h2>
            {post.trackedUrl ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-ink-muted">{copy.link}</span>
                <code className="min-w-0 break-all">{post.trackedUrl}</code>
                <Button type="button" variant="outline" onClick={() => navigator.clipboard.writeText(post.trackedUrl ?? '').then(() => setCopied(post.id))}>
                  <span aria-live="polite">{copied === post.id ? copy.copied : copy.copy}</span>
                </Button>
              </div>
            ) : null}
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-5">
              {(
                [
                  [copy.visits, String(post.visits)],
                  [copy.inquiries, String(post.inquiries)],
                  [copy.reach, metric(post, post.reach)],
                  [copy.engagements, metric(post, post.engagements)],
                  [copy.clicks, metric(post, post.clicks)],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-ink-muted">{label}</dt>
                  <dd className={/^\d+$/.test(value) ? 'text-xl font-semibold tabular-nums' : 'text-ink-muted'}>{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  )
}
