'use client'
// 还没有首页时的入口：用示例内容建首页，成功后刷新服务端数据。
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { createHomeAction } from './actions'
import type { EditorLocale } from './demo-page'

export function CreateHome({ siteId, locale }: { siteId: string; locale: EditorLocale }) {
  const t = useTranslations('editor')
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const r = await createHomeAction(siteId, locale).catch((e: unknown) => ({ ok: false as const, message: String(e) }))
    setBusy(false)
    if (r.ok) router.refresh()
    else setError(r.message)
  }
  return (
    <div className="mt-6 max-w-md">
      <p className="text-sm">{t('noHomeYet')}</p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void go()}
        className="ui-interactive mt-3 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40"
      >
        {t('createHome')}
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('errorGeneric', { message: error })}
        </p>
      ) : null}
    </div>
  )
}
