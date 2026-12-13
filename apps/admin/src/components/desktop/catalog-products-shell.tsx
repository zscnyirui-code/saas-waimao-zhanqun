// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D09 产品 (8:727) + D24 产品编辑 (26:1777) 只读桌面壳。
// 严格遵守既有锁测 adm-prod-pack-preview.test.ts L117-121 边界：
// 无 <button>、[role="button"]、<a>、<form>、<input>、<select>、<textarea>、<time>，
// 同时完整呈现 Tokens v2、7 档字号、7 列表头、诚实空态与原生 <details> D24 预览（复用 DataRow 与 Stepper）。
import { DataRow } from '@/components/ui/data-row'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { CATALOG_COPY, normalizeCatalogLocale, PRODUCT_DETAIL_TAB_KEYS, PRODUCT_FILTER_KEYS, PRODUCT_SORT_KEYS } from './catalog-data'

export function ProductsReadonlyShell({ locale, showStepper = true }: { locale: string; showStepper?: boolean }) {
  const copy = CATALOG_COPY[normalizeCatalogLocale(locale)].products

  return (
    <div data-catalog-page="products-readonly" className="space-y-5">
      {/* D09 PageHeader (8:816) */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex min-h-10 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body-strong text-ink-muted">
            {copy.batchImport}
          </span>
          <span className="inline-flex min-h-10 items-center rounded-[var(--radius-control)] bg-brand-soft px-3.5 py-2 type-body-strong text-brand">
            {copy.createProduct}
          </span>
        </div>
      </header>

      {/* D09 Filters (8:824) — 诚实 0 计数胶囊 */}
      <section aria-label={copy.filtersLabel} className="flex flex-wrap items-center gap-2">
        {PRODUCT_FILTER_KEYS.map((key, index) => (
          <span
            key={key}
            className={
              index === 0
                ? 'inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-pill)] bg-ink px-3 type-caption text-on-brand'
                : 'inline-flex h-8 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3 type-caption text-ink'
            }
          >
            {index === 0 ? <span aria-hidden="true" className="size-1.5 rounded-full bg-on-brand" /> : null}
            <span>{copy.filterTabs[key]}</span>
          </span>
        ))}
        <span className="ml-auto type-caption text-ink-muted">{copy.summaryTemplate}</span>
      </section>

      {/* D09 主表卡 (8:837) — 7 列语义表头 + 诚实空态 */}
      <section className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-surface-muted">
                {PRODUCT_SORT_KEYS.map((colKey) => (
                  <th key={colKey} scope="col" className="px-3 py-2.5 type-caption font-medium text-ink-muted">
                    {copy.columns[colKey]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={PRODUCT_SORT_KEYS.length} className="px-5 py-10 text-center">
                  <div className="mx-auto max-w-md space-y-1.5">
                    <p className="type-body-strong text-ink">{copy.emptyTitle}</p>
                    <p className="type-body text-ink-muted">{copy.emptyBody}</p>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 产品编辑结构只读预览 — 原生 <details>/<summary>，不引入受限按钮 */}
      <details className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <summary className="cursor-pointer list-none type-h3 text-ink">{copy.readonlyDisclosure.replace(/\s*D24\s*/g, ' ').trim()}</summary>
        <div className="mt-4 space-y-4 border-t border-line pt-4">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.readonlySectionTitle.replace(/\s*[（(]D24[）)]/g, '').trim()}</h2>
            <p className="type-body text-ink-muted">{copy.readonlySectionHint}</p>
          </div>

          <div className="flex flex-wrap gap-2 border-b border-line pb-3">
            {PRODUCT_DETAIL_TAB_KEYS.map((tabKey, idx) => (
              <span
                key={tabKey}
                className={
                  idx === 1
                    ? 'rounded-[var(--radius-pill)] bg-brand-soft px-3 py-1 type-caption font-medium text-brand'
                    : 'rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 type-caption text-ink-muted'
                }
              >
                {copy.detail.tabs[tabKey]}
              </span>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="type-h3 text-ink">{copy.detail.paramsTitle}</h3>
                <span className="type-caption text-brand">{copy.detail.addFromLedger}</span>
              </div>
              <DataRow label={copy.detail.paramsEmptyLabel} value={copy.detail.paramsEmptyValue} />
              <DataRow label={copy.detail.factRuleLabel} value={copy.detail.factRuleValue} />
            </div>

            <div className="space-y-3">
              <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{copy.detail.completenessTitle}</h3>
                {showStepper ? (
                  <Stepper aria-label={copy.detail.completenessTitle}>
                    {copy.detail.completenessSteps.map((s) => (
                      <StepperItem key={s.step} step={s.step} label={s.label} state={s.state} />
                    ))}
                  </Stepper>
                ) : (
                  <ul className="space-y-2">
                    {copy.detail.completenessSteps.map((s) => (
                      <li key={s.step} className="flex items-center gap-2 type-body text-ink">
                        <span
                          aria-hidden="true"
                          className={
                            s.state === 'current'
                              ? 'inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-brand bg-brand-soft type-caption font-medium text-brand'
                              : 'inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-line bg-surface-muted type-caption text-ink-muted'
                          }
                        >
                          {s.step}
                        </span>
                        <span className={s.state === 'current' ? 'font-medium text-ink' : 'text-ink-muted'}>{s.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="space-y-1.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{copy.detail.referencesTitle}</h3>
                <p className="type-body text-ink-muted">{copy.detail.referencesEmpty}</p>
              </div>
              <div className="space-y-1.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{copy.detail.versionsTitle}</h3>
                <p className="type-body text-ink-muted">{copy.detail.versionsEmpty}</p>
              </div>
            </div>
          </div>
        </div>
      </details>
    </div>
  )
}
