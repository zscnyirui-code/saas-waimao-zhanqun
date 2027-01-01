'use client'
// 还没有首页时的入口：先选行业模板，一次生成整站草稿；也可以只用示例内容建一个首页。成功后刷新服务端数据。
import { useRouter } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'
import { createHomeAction } from './actions'
import type { EditorLocale } from './demo-page'
import { TemplateStart } from './template-start'
import en from './template-start/en.json'
import zhCN from './template-start/zh-CN.json'

export function CreateHome({ siteId, locale }: { siteId: string; locale: EditorLocale }) {
  const t = useTranslations('editor')
  const uiLocale: EditorLocale = useLocale() === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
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
    <div className="mt-6 max-w-5xl">
      <p className="px-4 text-sm">{t('noHomeYet')}</p>
      <TemplateStart
        uiLocale={uiLocale}
        contentLocale={locale}
        canEdit
        siteId={siteId}
        pageId={null}
        requiredBlockIds={[]}
        onApplied={() => router.refresh()}
      />
      <p className="mt-4 px-4 text-sm text-ink-muted">{copy.other}</p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void go()}
        className="ui-interactive mx-4 mt-3 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40"
      >
        {t('createHome')}
      </button>
      {error ? (
        <p role="alert" className="mx-4 mt-2 text-sm text-danger">
          {t('errorGeneric', { message: error })}
        </p>
      ) : null}
    </div>
  )
}
