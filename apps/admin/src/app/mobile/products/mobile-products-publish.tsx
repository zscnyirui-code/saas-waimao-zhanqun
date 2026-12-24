'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:3] · M08 手机简易发布与显式同意勾选（57:211），挂载于 /mobile/products。
// 所有操作按钮 min-h-11（>=44px），显式勾选同意前禁用提交按钮。
import Link from 'next/link'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

/** `linkOnly` drops the block toggles and consent checkbox, which nothing stores, and keeps the links to the pages that save. */
export function MobileProductsPublishCard({ locale, linkOnly = false }: { locale: string; linkOnly?: boolean }) {
  const copy = locale === 'en' ? en : zhCN
  const [showExpo, setShowExpo] = useState(false)
  const [consented, setConsented] = useState(false)
  const [saved, setSaved] = useState(false)

  return (
    <section
      data-mobile-publish-card=""
      className="mx-auto mt-4 w-full max-w-2xl space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
    >
      {linkOnly ? (
        <div className="space-y-1">
          <h2 className="type-h3 text-ink">{copy.linkTitle}</h2>
          <p className="text-xs text-ink-muted">{copy.linkBody}</p>
        </div>
      ) : (
        <>
          <div className="space-y-1">
            <h2 className="type-h3 text-ink">{copy.title}</h2>
            <p className="text-xs text-ink-muted">{copy.subtitle}</p>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-ink-muted">{copy.blocksTitle}</p>
            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
              <li className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                <span className="text-ink">{copy.blocks.hero.label}</span>
                <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 font-medium text-brand">{copy.blocks.hero.tag}</span>
              </li>
              <li className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                <span className="text-ink">{copy.blocks.certs.label}</span>
                <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 font-medium text-ink-muted">{copy.blocks.certs.tag}</span>
              </li>
              <li className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <span className="text-ink">{copy.blocks.expo.label}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-pressed={showExpo}
                  className="min-h-11 shrink-0"
                  onClick={() => {
                    setShowExpo((prev) => !prev)
                    setConsented(false)
                    setSaved(false)
                  }}
                >
                  {showExpo ? copy.toggleExpoShow : copy.toggleExpoHide}
                </Button>
              </li>
              <li className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                <span className="text-ink">{copy.blocks.rfq.label}</span>
                <span className="shrink-0 rounded-full bg-ok-soft px-2 py-0.5 font-medium text-ok">{copy.blocks.rfq.tag}</span>
              </li>
            </ul>
          </div>

          <div className="space-y-2.5 border-t border-line pt-3">
            <h3 className="text-xs font-semibold text-ink">{copy.consentTitle}</h3>
            <p className="text-xs text-ink-muted">{copy.consentDesc}</p>
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink">
              <input
                type="checkbox"
                data-mobile-publish-field="consent"
                checked={consented}
                onChange={(e) => {
                  setConsented(e.target.checked)
                  setSaved(false)
                }}
                className="size-4 shrink-0 accent-brand"
              />
              <span>{copy.consentCheckbox}</span>
            </label>

            <Button type="button" data-mobile-publish-action="submit" disabled={!consented} className="min-h-11 w-full" onClick={() => setSaved(true)}>
              {copy.submitAction}
            </Button>

            {saved ? (
              <p data-mobile-publish-status="saved" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                {copy.savedStatus}
              </p>
            ) : null}
          </div>
        </>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Button asChild variant="outline" className="min-h-11 w-full">
          <Link href="/editor">{copy.openEditor}</Link>
        </Button>
        <Button asChild variant="outline" className="min-h-11 w-full">
          <Link href="/seo">{copy.openSeo}</Link>
        </Button>
      </div>
    </section>
  )
}
