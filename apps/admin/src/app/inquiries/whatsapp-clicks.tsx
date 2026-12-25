'use client'

import { useState } from 'react'
import type { WhatsappClicksView } from '@/server/whatsapp-clicks'

const COPY = {
  en: {
    title: 'WhatsApp contacts',
    note: 'Buyers who pressed the WhatsApp button on your site. The conversation happens in WhatsApp, so these are not inquiries.',
    loading: 'Loading…',
    failed: 'Could not load the clicks. Close and open this section to try again.',
    empty: 'No WhatsApp clicks in the last 30 days.',
    total: 'Clicks in the last 30 days',
    unknown: 'Country unknown',
  },
  'zh-CN': {
    title: 'WhatsApp 联系',
    note: '在您网站上点过 WhatsApp 按钮的买家。对话发生在 WhatsApp 里，所以不算作询盘。',
    loading: '加载中…',
    failed: '点击记录加载失败，请收起后重新展开。',
    empty: '最近 30 天没有 WhatsApp 点击。',
    total: '最近 30 天点击次数',
    unknown: '国家未知',
  },
}

export function WhatsappClicks({ locale }: { locale: string }) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [view, setView] = useState<WhatsappClicksView | 'failed' | null>(null)

  async function load() {
    setView(null)
    try {
      const res = await fetch('/api/merchant/whatsapp-clicks', { cache: 'no-store' })
      setView(res.ok ? ((await res.json()) as WhatsappClicksView) : 'failed')
    } catch {
      setView('failed')
    }
  }

  return (
    <details
      data-whatsapp-clicks=""
      className="mx-auto mt-4 max-w-2xl rounded-[var(--radius-card)] border border-line bg-surface px-5 text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open) void load()
      }}
    >
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-ink">{t.title}</summary>
      <div className="space-y-2 pb-4">
        <p className="text-ink-muted">{t.note}</p>
        {view === null ? <p role="status">{t.loading}</p> : null}
        {view === 'failed' ? <p role="alert">{t.failed}</p> : null}
        {view && view !== 'failed' ? (
          view.total === 0 ? (
            <p className="text-ink">{t.empty}</p>
          ) : (
            <>
              <p className="font-medium text-ink">
                {t.total}: {view.total}
              </p>
              <ul className="divide-y divide-line">
                {view.latest.map((click) => (
                  <li key={`${click.atIso}-${click.pagePath}`} className="flex flex-wrap justify-between gap-x-4 py-2 text-ink">
                    <span className="min-w-0 break-all">{click.pagePath}</span>
                    <span className="text-ink-muted">
                      {click.country ? (new Intl.DisplayNames([locale], { type: 'region' }).of(click.country) ?? click.country) : t.unknown} ·{' '}
                      {new Date(click.atIso).toLocaleString(locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )
        ) : null}
      </div>
    </details>
  )
}
