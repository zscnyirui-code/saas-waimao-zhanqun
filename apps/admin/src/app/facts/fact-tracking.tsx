'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { FactTracking, FactUse } from '@/server/fact-tracking'

const copy = {
  'zh-CN': {
    remindTitle: '到期提醒',
    remindDetail: '到期日当天（UTC）起，事实视为已过期，之后生成或发布的页面不再带它。已经发布的站点要重新发布才会撤下。',
    expired: '已过期',
    days: (n: number) => `还有 ${n} 天到期`,
    urgent: '7 天内',
    soon: '30 天内',
    usedBy: (n: number) => (n ? `${n} 处内容在用` : '暂无内容引用'),
    title: '使用追踪',
    detail: '哪些页面草稿、商品价格、文章、帖子和报价引用了哪条事实。事实改了或过期了，受影响的内容排在前面。',
    empty: '还没有任何内容引用事实。',
    state: { current: '现行', expired: '已过期，需处理', replaced: '已改，需处理', unusable: '已不可用，需处理' },
    kind: { page: '页面草稿', price: '商品公开价格', article: '文章', quote: '报价', post: '帖子', reply: '回复草稿' } satisfies Record<
      FactUse['kind'],
      string
    >,
    newValue: '现行值',
    noNewValue: '还没有确认过的新值：请录入并确认新值，或在编辑器里去掉这处引用。',
    sync: '把页面草稿改用现行值',
    synced: (n: number) => `已更新 ${n} 个页面草稿。重新发布站点后线上生效。`,
    failed: '没有更新成功。页面可能正被别人编辑，请稍后再试。',
  },
  en: {
    remindTitle: 'Expiry reminders',
    remindDetail:
      'From its expiry date (UTC) a fact counts as expired and is left out of pages generated or published afterwards. A site already online drops it when you publish again.',
    expired: 'Expired',
    days: (n: number) => `Expires in ${n} day${n === 1 ? '' : 's'}`,
    urgent: 'Within 7 days',
    soon: 'Within 30 days',
    usedBy: (n: number) => (n ? `Used in ${n} place${n === 1 ? '' : 's'}` : 'Not used in any content'),
    title: 'Where facts are used',
    detail: 'Which page drafts, product prices, articles, posts and quotes use each fact. Content affected by a changed or expired fact comes first.',
    empty: 'No content uses a fact yet.',
    state: { current: 'Current', expired: 'Expired, needs attention', replaced: 'Changed, needs attention', unusable: 'Not usable, needs attention' },
    kind: { page: 'Page draft', price: 'Public product price', article: 'Article', quote: 'Quote', post: 'Post', reply: 'Reply draft' } satisfies Record<
      FactUse['kind'],
      string
    >,
    newValue: 'Current value',
    noNewValue: 'No confirmed new value yet: add and confirm one, or remove the reference in the editor.',
    sync: 'Switch page drafts to the current value',
    synced: (n: number) => `${n} page draft${n === 1 ? '' : 's'} updated. Publish the site again to update what is online.`,
    failed: 'The update did not go through. Someone may be editing a page; try again shortly.',
  },
}

const card = 'min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const pill = 'inline-flex shrink-0 rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium'
const href: Record<FactUse['kind'], string> = {
  page: '/editor',
  price: '/products',
  article: '/marketing/content-hub',
  quote: '/quotes',
  post: '/marketing/posts',
  reply: '/inquiries',
}
const name = (f: { attributeKey: string; subject: string | null; value: string }) => [f.subject, f.attributeKey, f.value].filter(Boolean).join(' · ')

export function ExpiryReminders({ locale, items }: { locale: 'en' | 'zh-CN'; items: FactTracking['expiring'] }) {
  const t = copy[locale]
  if (items.length === 0) return null
  return (
    <section aria-labelledby="fact-expiry-title" className={card}>
      <h2 id="fact-expiry-title" className="type-h3 text-ink">
        {t.remindTitle}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{t.remindDetail}</p>
      <ul className="mt-3 divide-y divide-line">
        {items.map((f) => (
          <li key={f.factId} data-expiring-fact={f.factId} className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:gap-3">
            <span className={`${pill} self-start ${f.daysLeft <= 7 ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn'}`}>
              {f.daysLeft <= 0 ? t.expired : f.daysLeft <= 7 ? t.urgent : t.soon}
            </span>
            <bdi className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">{name(f)}</bdi>
            <span className="text-ink-muted tabular-nums">
              {f.validUntil} · {f.daysLeft <= 0 ? t.expired : t.days(f.daysLeft)} · {t.usedBy(f.useCount)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function FactUsageList({ locale, items, canSync }: { locale: 'en' | 'zh-CN'; items: FactTracking['used']; canSync: boolean }) {
  const t = copy[locale]
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  async function sync(factId: string) {
    setBusy(factId)
    setNotice('')
    try {
      const res = await fetch(`/api/merchant/facts/${factId}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!res.ok) throw new Error('failed')
      setNotice(t.synced(((await res.json()) as { pages: number }).pages))
      router.refresh()
    } catch {
      setNotice(t.failed)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-labelledby="fact-usage-title" className={card}>
      <h2 id="fact-usage-title" className="type-h3 text-ink">
        {t.title}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{t.detail}</p>
      <p role="status" className="mt-2 text-sm text-ink">
        {notice}
      </p>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">{t.empty}</p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((f) => (
            <li key={f.factId} data-used-fact={f.factId} data-used-state={f.state} className="space-y-1.5 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`${pill} ${f.state === 'current' ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger'}`}>{t.state[f.state]}</span>
                <bdi className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{name(f)}</bdi>
              </div>
              <ul className="space-y-1">
                {f.uses.map((u) => (
                  <li key={`${u.kind}:${u.id}`}>
                    <a className="inline-block min-h-6 text-brand underline [overflow-wrap:anywhere]" href={href[u.kind]}>
                      {t.kind[u.kind]}: <bdi>{u.label}</bdi>
                    </a>
                  </li>
                ))}
              </ul>
              {f.state !== 'current' && (
                <p className="text-ink-muted [overflow-wrap:anywhere]">
                  {f.replacement ? (
                    <>
                      {t.newValue}: <bdi>{f.replacement.value}</bdi>
                    </>
                  ) : (
                    t.noNewValue
                  )}
                </p>
              )}
              {canSync && f.replacement && f.uses.some((u) => u.kind === 'page') && (
                <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={busy !== null} onClick={() => void sync(f.factId)}>
                  {t.sync}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
