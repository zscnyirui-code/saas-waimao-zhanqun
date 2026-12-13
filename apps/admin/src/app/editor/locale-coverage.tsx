'use client'

import { SITE_LOCALES } from '@platform/core/locale'
import { useTranslations } from 'next-intl'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { EditorLocale } from './demo-page'
import en from './locale-coverage/en.json'
import zhCN from './locale-coverage/zh-CN.json'

// #196 只返回 R1 三行；来源语言可以是其他已登记的站点语言。
const row = z
  .strictObject({
    locale: z.enum(['en', 'zh-CN', 'zh-TW']),
    enabled: z.boolean(),
    hasDraft: z.boolean(),
    status: z.enum(['UP_TO_DATE', 'STALE', 'MANUAL_LOCKED']).nullable(),
    sourceLocale: z.enum(SITE_LOCALES).nullable(),
  })
  .refine((r) => (r.status === null) === (r.sourceLocale === null) && r.locale !== r.sourceLocale)
const projection = z.strictObject({
  locales: z.tuple([row, row, row]).refine(([a, b, c]) => a.locale === 'en' && b.locale === 'zh-CN' && c.locale === 'zh-TW'),
})

type Props = { persisted: { pageId: string }; locale: EditorLocale }
type Data = z.infer<typeof projection>
type Result = Data | 'loading' | 'login' | 'forbidden' | 'missing' | 'failure'

async function readCoverage(pageId: string, signal: AbortSignal): Promise<Result> {
  if (!z.guid().safeParse(pageId).success) return 'failure'
  const response = await fetch(`/api/merchant/pages/${pageId}/locale-coverage`, {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 404) return 'missing'
  if (response.status !== 200) return 'failure'
  const value = projection.safeParse(await response.json())
  return value.success ? value.data : 'failure'
}

function Languages({ data, copy }: { data: Data; copy: typeof zhCN }) {
  return (
    <>
      <p role="status" className="text-ink-muted">
        {copy.scope}
      </p>
      <ul aria-label={copy.title} className="mt-3 list-disc divide-y divide-line pl-5 marker:text-ink-muted">
        {data.locales.map(({ locale, enabled, hasDraft, status, sourceLocale }) => (
          <li key={locale} className="py-3">
            <h3 className="font-semibold">
              {copy.languages[locale]} <span className="font-normal text-ink-muted">({locale})</span>
            </h3>
            <dl className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <dt className="text-ink-muted">{copy.site}</dt>
                <dd>{enabled ? copy.enabled : copy.disabled}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.draft}</dt>
                <dd>{hasDraft ? copy.present : copy.absent}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.status}</dt>
                <dd>{status === null ? copy.none : copy.states[status]}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.source}</dt>
                <dd>{sourceLocale ?? copy.none}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </>
  )
}

export function LocaleCoverage({ persisted, locale }: Props) {
  const t = useTranslations()
  const copy = locale === 'en' ? en : zhCN
  const panelId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  // EditorPage 每次从服务端加载都会创建新的 persisted 对象。即使是同一页，也不能沿用上次会话的快照。
  // 这里仅判断展示范围；访问权限始终由 GET 在当前会话下检查。
  const [panel, setPanel] = useState<{ scope: Props['persisted']; result: Result } | null>(null)
  const result = panel?.scope === persisted ? panel.result : null

  useEffect(() => {
    if (!panel) return
    if (panel.scope !== persisted) {
      setPanel(null)
      return
    }
    if (panel.result !== 'loading') return
    const controller = new AbortController()
    const { signal } = controller
    void readCoverage(persisted.pageId, signal).then(
      (data) => {
        if (!signal.aborted) setPanel({ scope: persisted, result: data })
      },
      () => {
        if (!signal.aborted) setPanel({ scope: persisted, result: 'failure' })
      },
    )
    return () => controller.abort()
  }, [persisted, panel])

  function refresh() {
    toggle.current?.focus()
    setPanel({ scope: persisted, result: 'loading' })
  }
  return (
    <section aria-label={copy.title} className="mt-3 max-w-3xl text-sm">
      <h2>
        <Button
          ref={toggle}
          type="button"
          variant="outline"
          className="min-h-11 max-w-full whitespace-normal text-left"
          aria-expanded={result !== null}
          aria-controls={panelId}
          onClick={() => (result === null ? refresh() : setPanel(null))}
        >
          <Icon name="chevronRight" className={result ? 'rotate-90' : ''} />
          {copy.title}
        </Button>
      </h2>
      <div id={panelId} hidden={result === null} className="mt-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        {result === null ? null : typeof result === 'object' ? (
          <>
            <Button type="button" variant="outline" className="mb-3 min-h-11" onClick={refresh}>
              {copy.refresh}
            </Button>
            <Languages data={result} copy={copy} />
          </>
        ) : result === 'loading' ? (
          <p role="status">{t('common.loading')}</p>
        ) : (
          <>
            <p role="alert">{copy[result]}</p>
            {result === 'login' ? (
              <Button variant="outline" className="mt-3 min-h-11" asChild>
                <a href="/login">{t('auth.signIn')}</a>
              </Button>
            ) : result === 'failure' ? (
              <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={refresh}>
                {t('common.retry')}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
