'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK：139:10226（S01 139:10227 / S02 139:10465 / S03 139:10703 / S04 139:10941）+ 手机 MS01（141:1499）。
// 遵循 MWG tabs（单行可横滚 tablist + 非纯色底线指示）、validate-input-after-interaction（交互后或提交后校验 + aria-invalid/role="alert"）与 form-factor-adaptation（>=44px 触控靶）。
import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Textarea } from '@/components/ui/textarea'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import type { SeoTabKey } from './seo-tab'

export type { SeoTabKey }

type PageSlotKey = 'home' | 'products' | 'quality' | 'oem' | 'contact'
type SeoLocaleKey = 'en' | 'zh-CN' | 'zh-TW' | 'es'

interface PageMeta {
  title: string
  description: string
}

const EMPTY_META: PageMeta = { title: '', description: '' }

interface PageDraft {
  meta: Partial<Record<SeoLocaleKey, PageMeta>>
  slug: string
  canonicalMode: 'auto' | 'custom'
  canonicalCustom: string
  allowIndex: boolean
  outputSchema: boolean
  showPrice: boolean
}

interface RedirectRule {
  id: string
  from: string
  to: string
}

// 仅压缩预览副本中的路径，保留每条手填边，便于删除后重新解析。
function previewDestinations(rules: readonly RedirectRule[]) {
  const ends = new Map(rules.map(({ from, to }) => [from, to]))
  for (const { from } of rules) {
    const chain = new Set<string>()
    let path = from
    while (!chain.has(path)) {
      const next = ends.get(path)
      if (next === undefined) break
      chain.add(path)
      path = next
    }
    for (const source of chain) ends.set(source, path)
  }
  return ends
}

const TAB_KEYS: readonly SeoTabKey[] = ['overview', 'pages', 'redirects', 'health']
const PAGE_SLOTS: readonly PageSlotKey[] = ['home', 'products', 'quality', 'oem', 'contact']
const LOCALE_OPTIONS: readonly { key: SeoLocaleKey; label: string }[] = [
  { key: 'en', label: 'English' },
  { key: 'zh-CN', label: '简体中文' },
  { key: 'zh-TW', label: '繁體中文' },
  { key: 'es', label: 'Español' },
]

const DEFAULT_DRAFTS: Record<PageSlotKey, PageDraft> = {
  home: {
    meta: {
      en: {
        title: 'Industrial Manufacturer | Direct B2B Supply',
        description: 'Review verified factory specifications, compliance documents, and direct OEM inquiry channels.',
      },
    },
    slug: '/',
    canonicalMode: 'auto',
    canonicalCustom: '',
    allowIndex: true,
    outputSchema: true,
    showPrice: false,
  },
  products: {
    meta: {
      en: {
        title: 'Product Catalog | Verified Specifications',
        description: 'Browse product specifications backed by confirmed factory facts and downloadable technical sheets.',
      },
    },
    slug: '/products',
    canonicalMode: 'auto',
    canonicalCustom: '',
    allowIndex: true,
    outputSchema: true,
    showPrice: false,
  },
  quality: {
    meta: {
      en: {
        title: 'Quality Control & Certifications',
        description: 'Inspect documented quality processes and verified compliance certificates.',
      },
    },
    slug: '/quality',
    canonicalMode: 'auto',
    canonicalCustom: '',
    allowIndex: true,
    outputSchema: true,
    showPrice: false,
  },
  oem: {
    meta: {
      en: {
        title: 'OEM & ODM Customization',
        description: 'Submit project drawings, MOQ expectations, and delivery targets for engineering review.',
      },
    },
    slug: '/oem',
    canonicalMode: 'auto',
    canonicalCustom: '',
    allowIndex: true,
    outputSchema: false,
    showPrice: false,
  },
  contact: {
    meta: {
      en: {
        title: 'Contact & Direct Inquiry',
        description: 'Reach our export sales engineering team with your model list and destination port.',
      },
    },
    slug: '/contact',
    canonicalMode: 'auto',
    canonicalCustom: '',
    allowIndex: true,
    outputSchema: false,
    showPrice: false,
  },
}

const SLUG_RE = /^\/[a-z0-9/-]*$/
const TARGET_RE = /^(\/[a-z0-9/._-]*|https:\/\/[^\s]+)$/i

export function SeoWorkbench({ locale, initialTab = 'overview' }: { locale: string; initialTab?: SeoTabKey }) {
  const copy = locale === 'en' ? en : zhCN
  const [activeTab, setActiveTab] = useState<SeoTabKey>(initialTab)

  const tabButtons = useRef<(HTMLButtonElement | null)[]>([])

  function handleTabKey(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
    const count = TAB_KEYS.length
    let next: number
    if (event.key === 'ArrowLeft') next = (index + count - 1) % count
    else if (event.key === 'ArrowRight') next = (index + 1) % count
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = count - 1
    else return

    const tab = TAB_KEYS[next]
    const button = tabButtons.current[next]
    if (!tab || !button) return
    event.preventDefault()
    setActiveTab(tab)
    button.focus()
  }

  // S02 state
  const [selectedSlot, setSelectedSlot] = useState<PageSlotKey>('products')
  const [editLocale, setEditLocale] = useState<SeoLocaleKey>('en')
  const [drafts, setDrafts] = useState<Record<PageSlotKey, PageDraft>>(DEFAULT_DRAFTS)
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [metaErrors, setMetaErrors] = useState<{ title?: string; description?: string; slug?: string }>({})
  const [metaSaved, setMetaSaved] = useState(false)

  // S03 state
  const [redirects, setRedirects] = useState<RedirectRule[]>([])
  const destinations = useMemo(() => previewDestinations(redirects), [redirects])
  const [fromPath, setFromPath] = useState('')
  const [toPath, setToPath] = useState('')
  const [redirectError, setRedirectError] = useState<string | null>(null)
  const [redirectStatus, setRedirectStatus] = useState<string | null>(null)

  // 编辑语言独立于后台显示语言。英文示例仅供英文，路径与收录设置仍属于整页。
  const page = drafts[selectedSlot]
  const currentDraft = { ...page, ...(page.meta[editLocale] ?? EMPTY_META) }

  function updateMeta(patch: Partial<PageMeta>) {
    setMetaSaved(false)
    setDrafts((prev) => {
      const draft = prev[selectedSlot]
      const next = { ...(draft.meta[editLocale] ?? EMPTY_META), ...patch }
      return { ...prev, [selectedSlot]: { ...draft, meta: { ...draft.meta, [editLocale]: next } } }
    })
  }

  function updateDraft(patch: Partial<PageDraft>) {
    setMetaSaved(false)
    setDrafts((prev) => ({
      ...prev,
      [selectedSlot]: { ...prev[selectedSlot], ...patch },
    }))
  }

  function validateMeta(draft: PageMeta & Pick<PageDraft, 'slug'>) {
    const errs: { title?: string; description?: string; slug?: string } = {}
    const trimmedTitle = draft.title.trim()
    if (trimmedTitle.length === 0 || trimmedTitle.length > 60) {
      errs.title = copy.pages.titleError
    }
    if (draft.description.trim().length > 160) {
      errs.description = copy.pages.descError
    }
    if (!SLUG_RE.test(draft.slug.trim())) {
      errs.slug = copy.pages.slugError
    }
    return errs
  }

  function handleMetaSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const errs = validateMeta(currentDraft)
    setMetaErrors(errs)
    if (Object.keys(errs).length > 0) {
      setMetaSaved(false)
      return
    }
    setMetaSaved(true)
  }

  function handleAddRedirect(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const from = fromPath.trim()
    const to = toPath.trim()
    setRedirectStatus(null)

    if (!SLUG_RE.test(from) || !TARGET_RE.test(to)) {
      setRedirectError(copy.redirects.errorFormat)
      return
    }
    if (from === to) {
      setRedirectError(copy.redirects.errorLoop)
      return
    }
    if (destinations.has(from)) {
      setRedirectError(copy.redirects.errorDuplicate)
      return
    }

    // 新源尚无出边，因此只有目标链的终点正是新源时才会成环。
    if (destinations.get(to) === from) {
      setRedirectError(copy.redirects.errorCycle)
      return
    }

    setRedirectError(null)
    setRedirects((prev) => [{ id: `${from}->${to}`, from, to }, ...prev])
    setFromPath('')
    setToPath('')
    setRedirectStatus(copy.redirects.addedStatus)
  }

  const overviewMetrics = [
    { key: 'indexed', ...copy.overview.metrics.indexed },
    { key: 'clicks', ...copy.overview.metrics.clicks },
    { key: 'ranking', ...copy.overview.metrics.ranking },
    { key: 'schema', ...copy.overview.metrics.schema },
  ]

  const issuesList: Array<{ key: string; severity: string; tone: string; title: string; desc: string; action: string; target: SeoTabKey }> = [
    { key: 'productCopy', tone: 'bg-danger-soft text-danger', ...copy.overview.issues.productCopy, target: 'pages' },
    { key: 'titleLength', tone: 'bg-warn-soft text-warn', ...copy.overview.issues.titleLength, target: 'pages' },
    { key: 'redirects', tone: 'bg-info-soft text-info', ...copy.overview.issues.redirects, target: 'redirects' },
    { key: 'altText', tone: 'bg-warn-soft text-warn', ...copy.overview.issues.altText, target: 'health' },
  ]

  const webmasterRows = [copy.overview.webmaster.gsc, copy.overview.webmaster.bing, copy.overview.webmaster.sitemap, copy.overview.webmaster.indexNow]

  const schemaRows = [
    copy.redirects.schemaRows.home,
    copy.redirects.schemaRows.product,
    copy.redirects.schemaRows.faq,
    copy.redirects.schemaRows.article,
    copy.redirects.schemaRows.video,
  ]

  const aiChecks = [copy.health.aiChecks.company, copy.health.aiChecks.specs, copy.health.aiChecks.faq, copy.health.aiChecks.locales]

  const vitalsRows = [
    { key: 'home', label: copy.health.vitalsRows.home },
    { key: 'productDetail', label: copy.health.vitalsRows.productDetail },
    { key: 'productList', label: copy.health.vitalsRows.productList },
  ]

  return (
    <div data-seo-workbench="" className="mx-auto w-full max-w-[1128px] space-y-5">
      {/* PageHeader */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </div>
        <Button type="button" variant="outline" className="min-h-11" disabled aria-disabled="true">
          {copy.connectGsc}
        </Button>
      </header>

      {/* MS01 移动端精简摘要条（390px 首屏可读，桌面端折叠隐藏） */}
      <section data-seo-mobile-summary="ms01" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:hidden">
        <span className="inline-flex items-center rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.mobileSummary.badge}</span>
        <p className="mt-2 text-sm text-ink-muted">{copy.mobileSummary.note}</p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setActiveTab('pages')}>
            {copy.mobileSummary.openPages}
          </Button>
          <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setActiveTab('redirects')}>
            {copy.mobileSummary.openRedirects}
          </Button>
          <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setActiveTab('health')}>
            {copy.mobileSummary.openHealth}
          </Button>
        </div>
      </section>

      {/* 4 Tabs: S01 / S02 / S03 / S04 */}
      <div role="tablist" aria-label={copy.tabsLabel} className="flex gap-1 overflow-x-auto border-b border-line pb-px">
        {TAB_KEYS.map((tabKey, index) => {
          const selected = activeTab === tabKey
          return (
            <button
              key={tabKey}
              id={`seo-tab-${tabKey}`}
              type="button"
              role="tab"
              ref={(button) => {
                tabButtons.current[index] = button
              }}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onFocus={(event) => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
              onKeyDown={(event) => handleTabKey(event, index)}
              onClick={() => setActiveTab(tabKey)}
              className="ui-interactive relative min-h-11 shrink-0 whitespace-nowrap border-b-2 border-transparent px-3.5 py-2 text-sm font-medium text-ink-muted hover:text-ink aria-selected:border-brand aria-selected:text-brand"
            >
              {copy.tabs[tabKey]}
            </button>
          )
        })}
      </div>

      {/* S01: Overview */}
      {activeTab === 'overview' ? (
        <section role="tabpanel" aria-labelledby="seo-tab-overview" data-seo-panel="overview" className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {overviewMetrics.map((m) => (
              <article key={m.key} className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
                <p className="type-caption text-ink-muted">{m.label}</p>
                <p className="type-metric mt-2 text-ink">{m.value}</p>
                <p className="type-caption mt-1 text-ink-subtle">{m.hint}</p>
              </article>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] lg:col-span-2">
              <h2 className="type-h3 text-ink">{copy.overview.issuesTitle}</h2>
              <p className="mt-1 text-sm text-ink-muted">{copy.overview.issuesNote}</p>
              <ul className="mt-4 divide-y divide-line">
                {issuesList.map((item) => (
                  <li key={item.key} className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${item.tone}`}>{item.severity}</span>
                        <span className="text-sm font-medium text-ink">{item.title}</span>
                      </div>
                      <p className="text-xs text-ink-muted">{item.desc}</p>
                    </div>
                    <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => setActiveTab(item.target)}>
                      {item.action}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="type-h3 text-ink">{copy.overview.webmasterTitle}</h2>
              <ul className="mt-4 space-y-3">
                {webmasterRows.map((row) => (
                  <li key={row.name} className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-ink">{row.name}</span>
                      <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">{row.status}</span>
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">{row.desc}</p>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      ) : null}

      {/* S02: Page Titles & Share Cards */}
      {activeTab === 'pages' ? (
        <section role="tabpanel" aria-labelledby="seo-tab-pages" data-seo-panel="pages" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <aside className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] lg:col-span-3">
            <h2 className="type-h3 text-ink">{copy.pages.listTitle}</h2>
            <ul className="mt-3 space-y-1.5">
              {PAGE_SLOTS.map((slot) => {
                const active = selectedSlot === slot
                return (
                  <li key={slot}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedSlot(slot)
                        setMetaErrors({})
                        setMetaSaved(false)
                      }}
                      className="ui-interactive flex min-h-11 w-full flex-col items-start justify-center rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-left text-sm hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
                    >
                      <span className="font-medium text-ink">{copy.pages.pageNames[slot]}</span>
                      <span className="max-w-full truncate text-xs text-ink-muted">{drafts[slot].slug}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </aside>

          <div className="min-w-0 space-y-5 lg:col-span-5">
            <form
              data-seo-form="page-meta"
              noValidate
              onSubmit={handleMetaSubmit}
              className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink">{copy.pages.localeLabel}</span>
                {/* biome-ignore lint/a11y/useSemanticElements: 语种切换为按钮组而非表单字段集，保留 role="group" + aria-pressed */}
                <div role="group" aria-label={copy.pages.localeLabel} className="flex flex-wrap gap-1.5">
                  {LOCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={editLocale === opt.key}
                      onClick={() => {
                        if (editLocale === opt.key) return
                        setEditLocale(opt.key)
                        setMetaErrors({})
                        setMetaSaved(false)
                      }}
                      className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="seo-page-title" className="text-sm font-medium text-ink">
                    {copy.pages.titleLabel}
                  </label>
                  <span className="text-xs tabular-nums text-ink-muted">{currentDraft.title.length} / 60</span>
                </div>
                <p id="seo-page-title-hint" className="text-xs text-ink-muted">
                  {copy.pages.titleHint}
                </p>
                <input
                  id="seo-page-title"
                  data-seo-field="title"
                  type="text"
                  required
                  value={currentDraft.title}
                  onChange={(e) => updateMeta({ title: e.target.value })}
                  onBlur={() => setMetaErrors((prev) => ({ ...prev, title: validateMeta(currentDraft).title }))}
                  aria-invalid={metaErrors.title ? 'true' : 'false'}
                  aria-describedby={metaErrors.title ? 'seo-page-title-hint seo-page-title-error' : 'seo-page-title-hint'}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                />
                {metaErrors.title ? (
                  <p id="seo-page-title-error" data-seo-error="title" role="alert" className="text-xs text-danger">
                    {metaErrors.title}
                  </p>
                ) : null}
              </div>

              <Textarea
                id="seo-page-desc"
                label={copy.pages.descLabel}
                hint={copy.pages.descHint}
                error={metaErrors.description}
                maxLength={160}
                showCount
                value={currentDraft.description}
                onChange={(e) => updateMeta({ description: e.target.value })}
                onBlur={() => setMetaErrors((prev) => ({ ...prev, description: validateMeta(currentDraft).description }))}
              />

              <div className="space-y-1.5">
                <label htmlFor="seo-page-slug" className="text-sm font-medium text-ink">
                  {copy.pages.slugLabel}
                </label>
                <p id="seo-page-slug-hint" className="text-xs text-ink-muted">
                  {copy.pages.slugHint}
                </p>
                <input
                  id="seo-page-slug"
                  data-seo-field="slug"
                  type="text"
                  required
                  value={currentDraft.slug}
                  onChange={(e) => updateDraft({ slug: e.target.value })}
                  onBlur={() => setMetaErrors((prev) => ({ ...prev, slug: validateMeta(currentDraft).slug }))}
                  aria-invalid={metaErrors.slug ? 'true' : 'false'}
                  aria-describedby={metaErrors.slug ? 'seo-page-slug-hint seo-page-slug-error' : 'seo-page-slug-hint'}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink aria-invalid:border-danger"
                />
                {metaErrors.slug ? (
                  <p id="seo-page-slug-error" data-seo-error="slug" role="alert" className="text-xs text-danger">
                    {metaErrors.slug}
                  </p>
                ) : null}
              </div>

              <div className="space-y-2 border-t border-line pt-3">
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={currentDraft.allowIndex}
                    onChange={(e) => updateDraft({ allowIndex: e.target.checked })}
                    className="size-4 accent-brand"
                  />
                  <span>{copy.pages.allowIndex}</span>
                </label>
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={currentDraft.outputSchema}
                    onChange={(e) => updateDraft({ outputSchema: e.target.checked })}
                    className="size-4 accent-brand"
                  />
                  <span>{copy.pages.outputSchema}</span>
                </label>
                <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={currentDraft.showPrice}
                    onChange={(e) => updateDraft({ showPrice: e.target.checked })}
                    className="size-4 accent-brand"
                  />
                  <span>{copy.pages.showPrice}</span>
                </label>
              </div>

              {metaSaved ? (
                <p data-seo-status="page-saved" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                  {copy.pages.savedStatus}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" className="min-h-11">
                  {copy.pages.saveDraft}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => {
                    const defaults = DEFAULT_DRAFTS[selectedSlot]
                    updateDraft({ ...defaults, meta: { ...page.meta, [editLocale]: defaults.meta[editLocale] ?? EMPTY_META } })
                    setMetaErrors({})
                  }}
                >
                  {copy.pages.resetDraft}
                </Button>
              </div>
            </form>
          </div>

          <div className="min-w-0 space-y-4 lg:col-span-4">
            <section data-seo-preview="serp" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="type-h3 text-ink">{copy.pages.previewTitle}</h2>
                <SegmentedControl
                  aria-label={copy.pages.previewDeviceLabel}
                  value={previewDevice}
                  onValueChange={(v) => setPreviewDevice(v as 'desktop' | 'mobile')}
                >
                  <SegmentedControlItem value="desktop" className="min-h-11">
                    {copy.pages.previewDesktop}
                  </SegmentedControlItem>
                  <SegmentedControlItem value="mobile" className="min-h-11">
                    {copy.pages.previewMobile}
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>
              <div className={`mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 ${previewDevice === 'mobile' ? 'max-w-[320px]' : ''}`}>
                <p className="truncate text-xs text-ink-muted">
                  example-merchant.com › {editLocale}
                  {currentDraft.slug === '/' ? '' : currentDraft.slug.replaceAll('/', ' › ')}
                </p>
                <p className="mt-1 text-base font-medium text-brand [overflow-wrap:anywhere]">{currentDraft.title || '—'}</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{currentDraft.description || '—'}</p>
              </div>
              <p className="mt-3 text-xs text-ink-subtle">{copy.pages.previewNotice}</p>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="type-h3 text-ink">{copy.pages.shareTitle}</h2>
              <div className="mt-3 overflow-hidden rounded-[var(--radius-control)] border border-line bg-canvas">
                <div className="flex h-24 items-center justify-center bg-surface-muted px-4 text-xs text-ink-muted">OG Image · 1200 × 630</div>
                <div className="space-y-1 p-3">
                  <p className="text-xs uppercase tracking-wide text-ink-subtle">EXAMPLE-MERCHANT.COM</p>
                  <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{currentDraft.title || '—'}</p>
                  <p className="text-xs text-ink-muted">{copy.pages.shareChannels}</p>
                </div>
              </div>
            </section>
          </div>
        </section>
      ) : null}

      {/* S03: 301 Redirects & Structured Data */}
      {activeTab === 'redirects' ? (
        <section role="tabpanel" aria-labelledby="seo-tab-redirects" data-seo-panel="redirects" className="space-y-5">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="type-h3 text-ink">{copy.redirects.title}</h2>
            <p className="mt-1 text-sm text-ink-muted">{copy.redirects.subtitle}</p>

            <form data-seo-form="redirect" noValidate onSubmit={handleAddRedirect} className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-4">
                <label htmlFor="seo-redirect-from" className="block text-xs font-medium text-ink">
                  {copy.redirects.fromLabel}
                </label>
                <input
                  id="seo-redirect-from"
                  data-seo-field="redirect-from"
                  type="text"
                  placeholder={copy.redirects.fromPlaceholder}
                  value={fromPath}
                  onChange={(e) => setFromPath(e.target.value)}
                  aria-invalid={redirectError ? 'true' : 'false'}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink"
                />
              </div>
              <div className="md:col-span-5">
                <label htmlFor="seo-redirect-to" className="block text-xs font-medium text-ink">
                  {copy.redirects.toLabel}
                </label>
                <input
                  id="seo-redirect-to"
                  data-seo-field="redirect-to"
                  type="text"
                  placeholder={copy.redirects.toPlaceholder}
                  value={toPath}
                  onChange={(e) => setToPath(e.target.value)}
                  aria-invalid={redirectError ? 'true' : 'false'}
                  className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 font-mono text-sm text-ink"
                />
              </div>
              <div className="flex items-end md:col-span-3">
                <Button type="submit" className="min-h-11 w-full">
                  {copy.redirects.addAction}
                </Button>
              </div>
            </form>

            {redirectError ? (
              <p data-seo-error="redirect" role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {redirectError}
              </p>
            ) : null}
            {redirectStatus ? (
              <p role="status" className="mt-3 rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                {redirectStatus}
              </p>
            ) : null}

            <div data-seo-redirect-list="" className="mt-4">
              {redirects.length === 0 ? (
                <p className="rounded-[var(--radius-control)] border border-dashed border-line p-4 text-sm text-ink-muted">{copy.redirects.emptyList}</p>
              ) : (
                <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
                  {redirects.map((rule) => (
                    <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                      <div className="min-w-0 flex-1 space-y-0.5 font-mono text-xs [overflow-wrap:anywhere]">
                        <span className="font-semibold text-ink">{rule.from}</span>
                        <span className="mx-2 text-ink-subtle">→ 301 →</span>
                        <span className="text-brand">{rule.to}</span>
                        {destinations.get(rule.from) !== rule.to ? (
                          <p className="text-ink-muted">
                            <span className="font-sans">{copy.redirects.finalLabel} </span>
                            <bdi>{destinations.get(rule.from)}</bdi>
                          </p>
                        ) : null}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        onClick={() => setRedirects((prev) => prev.filter((item) => item.id !== rule.id))}
                      >
                        {copy.redirects.removeAction}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="type-h3 text-ink">{copy.redirects.schemaTitle}</h2>
              <p className="mt-1 text-xs text-ink-muted">{copy.redirects.schemaRuleNote}</p>
              <ul className="mt-4 divide-y divide-line">
                {schemaRows.map((row) => (
                  <li key={row.pageType} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{row.pageType}</p>
                      <p className="font-mono text-xs text-ink-muted">{row.types}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">{row.status}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="type-h3 text-ink">{copy.redirects.robotsTitle}</h2>
              <p className="mt-1 text-xs text-ink-muted">{copy.redirects.robotsNote}</p>
              <pre
                data-seo-robots=""
                className="mt-4 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas p-4 font-mono text-xs leading-relaxed text-ink"
              >{`User-agent: *
Disallow: /_api/
Disallow: /preview/
Sitemap: /sitemap.xml`}</pre>
            </div>
          </div>
        </section>
      ) : null}

      {/* S04: AI Search Visibility & Page Health */}
      {activeTab === 'health' ? (
        <section role="tabpanel" aria-labelledby="seo-tab-health" data-seo-panel="health" className="space-y-5">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="type-h3 text-ink">{copy.health.aiTitle}</h2>
              <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">{copy.health.aiStatus}</span>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {aiChecks.map((check) => (
                <article key={check.label} className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <p className="text-xs font-medium text-ink-muted">{check.label}</p>
                  <p className="type-metric mt-1.5 text-ink">{check.value}</p>
                  <p className="mt-1 text-xs text-ink-subtle">{check.note}</p>
                </article>
              ))}
            </div>
            <p className="mt-4 rounded-[var(--radius-control)] bg-info-soft px-3.5 py-2.5 text-xs text-info">{copy.health.aiCompliance}</p>
          </div>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="type-h3 text-ink">{copy.health.similarityTitle}</h2>
            <p className="mt-2 text-sm text-ink-muted">{copy.health.similarityEmpty}</p>
          </div>

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="type-h3 text-ink">{copy.health.vitalsTitle}</h2>
            <p className="mt-1 text-xs text-ink-muted">{copy.health.vitalsBudget}</p>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[480px] text-left text-sm">
                <thead className="border-b border-line text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {copy.health.vitalsCols.page}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {copy.health.vitalsCols.lcp}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {copy.health.vitalsCols.cls}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {copy.health.vitalsCols.inp}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {copy.health.vitalsCols.js}
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      {copy.health.vitalsCols.state}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {vitalsRows.map((row) => (
                    <tr key={row.key}>
                      <th scope="row" className="py-2.5 pr-3 font-medium text-ink">
                        {row.label}
                      </th>
                      <td className="py-2.5 pr-3 tabular-nums text-ink-muted">—</td>
                      <td className="py-2.5 pr-3 tabular-nums text-ink-muted">—</td>
                      <td className="py-2.5 pr-3 tabular-nums text-ink-muted">—</td>
                      <td className="py-2.5 pr-3 tabular-nums text-ink-muted">—</td>
                      <td className="py-2.5 text-xs text-ink-subtle">{copy.health.pendingMeasure}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  )
}
