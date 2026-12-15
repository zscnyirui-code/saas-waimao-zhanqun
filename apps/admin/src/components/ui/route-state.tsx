'use client'

// 通用路由加载骨架与出错恢复边界（Tokens v2 · mwg: accessibility / spinner / css-layout）。
// 不渲染重复 <main> 地标，尊重 prefers-reduced-motion（motion-reduce:animate-none），
// 出错卡绝不向 DOM 泄露原始 error.message、stack 或内部凭据。
import Link from 'next/link'
import { useLocale } from 'next-intl'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import en from './route-state-messages.en.json'
import zhCN from './route-state-messages.zh-CN.json'

export type RouteStateSection = keyof typeof zhCN.sections
export type RouteSkeletonLayout = 'table' | 'cards' | 'split'

const SAFE_DIGEST_RE = /^[A-Za-z0-9_-]{4,40}$/

function resolveCopy(locale: string) {
  return locale === 'en' ? en : zhCN
}

function sanitizeDigest(digest: string | undefined): string | null {
  if (!digest) return null
  const trimmed = digest.trim()
  return SAFE_DIGEST_RE.test(trimmed) ? trimmed : null
}

export interface RouteSkeletonProps {
  section: RouteStateSection
  layout?: RouteSkeletonLayout
  locale?: string
}

export function RouteSkeleton({ section, layout = 'cards', locale }: RouteSkeletonProps) {
  const activeLocale = useLocale()
  const copy = resolveCopy(locale ?? activeLocale)
  const sectionCopy = copy.sections[section]

  return (
    <section
      data-route-state="loading"
      data-route-section={section}
      aria-busy="true"
      aria-label={sectionCopy.loadingTitle}
      className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-6"
    >
      <progress aria-label={copy.loadingLabel} className="sr-only" />
      <p role="status" className="sr-only">
        {sectionCopy.loadingTitle}
      </p>

      {/* 页头占位 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2.5">
          <SkeletonLine className="h-7 w-48 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-80 max-w-full motion-reduce:animate-none" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SkeletonLine className="h-10 w-28 rounded-[var(--radius-control)] motion-reduce:animate-none" />
          <SkeletonLine className="h-10 w-32 rounded-[var(--radius-control)] motion-reduce:animate-none" />
        </div>
      </div>

      {/* 按页面布局类型呈现对称骨架 */}
      {layout === 'table' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          </div>
          <SkeletonTable rows={5} columns={4} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </div>
      ) : layout === 'split' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <SkeletonCard lines={5} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={4} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SkeletonCard lines={4} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={4} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={4} label={copy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </div>
      )}
    </section>
  )
}

export interface RouteErrorProps {
  section: RouteStateSection
  error?: Error & { digest?: string }
  reset: () => void
  homeHref?: string
  locale?: string
}

export function RouteError({ section, error, reset, homeHref = '/', locale }: RouteErrorProps) {
  const activeLocale = useLocale()
  const copy = resolveCopy(locale ?? activeLocale)
  const sectionCopy = copy.sections[section]
  const safeDigest = sanitizeDigest(error?.digest)

  return (
    <section data-route-state="error" data-route-section={section} className="mx-auto w-full min-w-0 max-w-2xl px-4 py-10 md:px-6">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
            <p className="type-caption font-medium text-danger">{copy.errorBadge}</p>
            <h1 className="type-h2 text-ink">{sectionCopy.errorTitle}</h1>
            <p className="type-body text-ink-muted">{sectionCopy.errorDescription}</p>
            <p className="type-caption text-ink-subtle">{copy.errorHint}</p>
            {safeDigest ? (
              <p className="type-caption font-mono text-ink-subtle">
                {copy.referenceCode}: {safeDigest}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="button" variant="default" data-route-action="retry" onClick={reset} className="ui-press-primary min-h-11">
            {copy.retry}
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href={homeHref} data-route-action="home">
              {copy.backHome}
            </Link>
          </Button>
        </div>
      </div>
    </section>
  )
}
