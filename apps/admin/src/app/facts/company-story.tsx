'use client'

import { SITE_LOCALES } from '@platform/core/locale'
import { useLocale } from 'next-intl'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'

const copy = {
  'zh-CN': {
    title: '公司故事',
    loading: '正在读取公司故事…',
    ready: '以下是各语言已保存的原文。',
    empty: '尚未填写公司故事。',
    missing: '未找到企业档案。',
    login: '登录已失效，请重新登录。',
    signIn: '重新登录',
    forbidden: '需要企业档案编辑权限才能查看公司故事。',
    failed: '暂时无法读取公司故事，请重试。',
    retry: '重试',
  },
  en: {
    title: 'Company story',
    loading: 'Loading the company story…',
    ready: 'Saved text by language.',
    empty: 'No company story has been saved yet.',
    missing: 'Company profile not found.',
    login: 'Your session has expired. Please sign in again.',
    signIn: 'Sign in again',
    forbidden: 'You need permission to edit the company profile to view this story.',
    failed: 'Could not load the company story. Please try again.',
    retry: 'Retry',
  },
}

// 0350 / 0300：只展示已存语言，不按站点开放语言过滤。不修改正文，{} 与缺少档案不同。
const baseline = z.strictObject({
  expectedStory: z.partialRecord(z.enum(SITE_LOCALES), z.string().regex(/[^ ]/)),
  expectedRevision: z.guid(),
})
type Story = [string, string][] | 'closed' | 'loading' | 'missing' | 'login' | 'forbidden' | 'failed'

async function readStory(signal: AbortSignal): Promise<Story> {
  const response = await fetch('/api/company/story/edit-baseline', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 404) return 'missing'
  if (response.status !== 200) return 'failed'
  // 修订并不代表已确认，不进入视图状态。
  return Object.entries(baseline.parse(await response.json()).expectedStory)
}

export function CompanyStory() {
  const locale = useLocale()
  const t = copy[locale === 'en' ? 'en' : 'zh-CN']
  const [story, setStory] = useState<Story>('closed')
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef<AbortController | null>(null)
  const id = useId()
  const open = story !== 'closed'

  useEffect(() => () => pending.current?.abort(), [])

  function load() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setStory('loading')

    function finish(value: Story) {
      if (controller.signal.aborted || pending.current !== controller) return
      window.clearTimeout(timeout)
      pending.current = null
      setStory(value)
    }
    const timeout = window.setTimeout(() => {
      finish('failed')
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    void readStory(controller.signal).then(finish, () => finish('failed'))
  }

  function toggle() {
    if (!open) return load()
    pending.current?.abort()
    pending.current = null
    setStory('closed')
  }

  return (
    <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm shadow-[var(--shadow-card)] lg:col-span-2 max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]">
      <h2>
        <Button ref={trigger} type="button" variant="outline" className="min-h-11" aria-expanded={open} aria-controls={id} onClick={toggle}>
          {t.title}
          <Icon name="chevronRight" className={open ? 'rotate-90' : undefined} />
        </Button>
      </h2>
      <div id={id} hidden={!open} className="mt-4 space-y-3">
        {(story === 'loading' || story === 'missing') && <p role="status">{t[story]}</p>}
        {(story === 'login' || story === 'forbidden' || story === 'failed') && <p role="alert">{t[story]}</p>}
        {story === 'login' && (
          <Button asChild variant="outline" className="min-h-11">
            <a href="/login">{t.signIn}</a>
          </Button>
        )}
        {story === 'failed' && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              trigger.current?.focus()
              load()
            }}
          >
            {t.retry}
          </Button>
        )}
        {Array.isArray(story) && <Originals rows={story} locale={locale} />}
      </div>
    </div>
  )
}

function Originals({ rows, locale }: { rows: [string, string][]; locale: string }) {
  const t = copy[locale === 'en' ? 'en' : 'zh-CN']
  if (!rows.length) return <p role="status">{t.empty}</p>
  const names = new Intl.DisplayNames(locale, { type: 'language' })
  return (
    <>
      <p role="status" className="text-ink-muted">
        {t.ready}
      </p>
      <dl className="divide-y divide-line">
        {rows.map(([lang, text]) => (
          <div key={lang} className="space-y-2 py-3">
            <dt className="font-medium">
              {names.of(lang === 'zh-CN' ? 'zh-Hans' : lang === 'zh-TW' ? 'zh-Hant' : lang)} ({lang})
            </dt>
            <dd className="leading-relaxed [overflow-wrap:anywhere]">
              <bdi lang={lang} translate="no" dir="auto" className="whitespace-pre-wrap">
                {text}
              </bdi>
            </dd>
          </div>
        ))}
      </dl>
    </>
  )
}
