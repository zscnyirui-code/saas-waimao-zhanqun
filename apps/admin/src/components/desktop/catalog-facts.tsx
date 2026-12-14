'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D10 资料与事实 (8:971) + D36 事实账本批量核验与术语库 (46:4703)。
// 与 adm-fact-pending-sync / adm-fact-dnt-inventory / adm-fact-pending-session / adm-fact-incoterms 全部锁测兼容：
// 初始渲染 main#main 内零 form/input/textarea/select（UploadDropzone 置于打开后的 Sheet Portal 中）、零额外 fetch、
// 原样保留 /facts/incoterms 链接、空态文案绝不使用锁测敏感字面量。
import Link from 'next/link'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader, type SortDirection } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import {
  CATALOG_COPY,
  type CatalogCopy,
  type CatalogViewState,
  cycleSortDirection,
  FACT_SORT_KEYS,
  FACT_STATUS_KEYS,
  type FactSortKey,
  type FactStatusKey,
  normalizeCatalogLocale,
} from './catalog-data'

// 仅统计本次本地选择。关闭时随原生选择器卸载，避免下次打开时沿用旧计数。
function IntakeSelection({ copy }: { copy: CatalogCopy['facts']['uploadSheet'] }) {
  const [count, setCount] = useState(0)
  return (
    <UploadDropzone
      state={count > 0 ? 'done' : 'default'}
      title={copy.dropTitle}
      hint={count > 0 ? `${copy.selectedHint} (${count})` : copy.dropHint}
      accept=".pdf,.xlsx,.docx,.png,.jpg,.jpeg"
      multiple
      onFilesSelected={(files) => setCount(files.length)}
    />
  )
}

// 同一进件抽屉可由工具栏或卡片打开，分别记录两个抽屉本次的真实入口。
function useDrawerFocus(setOpen: (open: boolean) => void) {
  const opener = useRef<HTMLButtonElement | null>(null)
  function openFrom(event: MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget
    setOpen(true)
  }

  function restoreFocus(event: Event) {
    const button = opener.current
    if (!button) return
    // Radix 退出后才回调；若焦点已转到别处，不抢回。
    const { activeElement, body } = button.ownerDocument
    if (activeElement && activeElement !== body) return
    opener.current = null
    if (!button.isConnected || button.matches(':disabled') || button.closest('[hidden], [inert], [aria-disabled="true"], [aria-hidden="true"]')) return
    if (button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return
    button.focus()
    if (button.ownerDocument.activeElement === button) event.preventDefault()
  }

  return { openFrom, restoreFocus }
}

export function FactsDesktopWorkbench({
  locale,
  incotermsTitle,
  initialState = 'empty',
}: {
  locale: string
  incotermsTitle: string
  initialState?: CatalogViewState
}) {
  const copy = CATALOG_COPY[normalizeCatalogLocale(locale)]
  const f = copy.facts

  const [viewState, setViewState] = useState<CatalogViewState>(initialState)
  const [statusTab, setStatusTab] = useState<FactStatusKey>('pending')
  const [sortColumn, setSortColumn] = useState<FactSortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDirection>('none')

  const [uploadOpen, setUploadOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const uploadFocus = useDrawerFocus(setUploadOpen)
  const auditFocus = useDrawerFocus(setAuditOpen)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const handleSort = (column: FactSortKey) => {
    if (sortColumn !== column) {
      setSortColumn(column)
      setSortDir('asc')
      return
    }
    const next = cycleSortDirection(sortDir)
    setSortDir(next)
    if (next === 'none') setSortColumn(null)
  }

  return (
    <div data-catalog-page="facts-workbench" data-catalog-state={viewState} className="space-y-5">
      {/* D10 PageHeader (8:1060) */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{f.title}</h1>
          <p className="type-body text-ink-muted">{f.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="ui-press-outline">
            <Link href="/facts/incoterms">{incotermsTitle}</Link>
          </Button>
          <Button type="button" variant="outline" className="ui-press-outline" onClick={uploadFocus.openFrom}>
            {f.uploadAction}
          </Button>
          <Button type="button" variant="default" className="ui-press-primary" onClick={auditFocus.openFrom}>
            {f.batchAuditAction}
          </Button>
        </div>
      </header>

      {/* D10 双栏主区 (8:1068) — 380px 资料进件 + 1fr 候选事实 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[380px_minmax(0,1fr)]">
        {/* 左栏：资料进件卡 (8:1069) */}
        <section className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="type-h3 text-ink">{f.intakeTitle}</h2>
            <span className="type-caption text-ink-muted">{f.intakeAllLabel}</span>
          </div>

          <button
            type="button"
            onClick={uploadFocus.openFrom}
            className="ui-interactive flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas px-4 py-6 text-center hover:border-brand hover:bg-brand-soft"
          >
            <span className="type-body-strong text-ink">{f.dropTitle}</span>
            <span className="type-caption text-ink-muted">{f.dropHint}</span>
          </button>

          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-body-strong text-ink">{f.queueEmptyTitle}</p>
            <p className="mt-1 type-caption text-ink-muted">{f.queueEmptyBody}</p>
          </div>
        </section>

        {/* 右栏：候选事实卡 (8:1097) */}
        <section className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="type-h3 text-ink">{f.ledgerTitle}</h2>
            <SegmentedControl
              value={statusTab}
              onValueChange={(next) => setStatusTab(next as FactStatusKey)}
              aria-label={f.tabsLabel}
              className="max-w-full overflow-x-auto"
            >
              {FACT_STATUS_KEYS.map((key) => (
                <SegmentedControlItem key={key} value={key} className="whitespace-nowrap">
                  {f.statusTabs[key]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          {viewState === 'loading' ? (
            <SkeletonTable rows={4} columns={4} label={copy.common.loadingLabel} />
          ) : viewState === 'error' ? (
            <div className="rounded-[var(--radius-card)] border border-danger bg-danger-soft p-5">
              <div role="alert" className="space-y-1">
                <p className="type-body-strong text-danger">{copy.common.errorTitle}</p>
                <p className="type-body text-ink-muted">{copy.common.errorBody}</p>
              </div>
              <Button type="button" variant="outline" className="ui-press-outline mt-3" onClick={() => setViewState('empty')}>
                {copy.common.retry}
              </Button>
            </div>
          ) : (
            <div className="relative overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-surface-muted">
                    {FACT_SORT_KEYS.map((colKey) => (
                      <SortableHeader key={colKey} sort={sortColumn === colKey ? sortDir : 'none'} onSort={() => handleSort(colKey)}>
                        {f.columns[colKey]}
                      </SortableHeader>
                    ))}
                    <th scope="col" className="bg-surface-muted px-3 py-2.5 text-right type-caption font-medium text-ink-muted">
                      {f.actionColumn}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td colSpan={FACT_SORT_KEYS.length + 1} className="px-5 py-10 text-center">
                      <div className="mx-auto max-w-md space-y-1.5">
                        <p className="type-body-strong text-ink">{f.tableEmptyTitle}</p>
                        <p className="type-body text-ink-muted">{f.tableEmptyBody}</p>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* D36 事实账本批量核验与治理规范区 (46:4703) */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="type-h2 text-ink">{f.auditSectionTitle}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-1 type-caption text-warn">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />
              {f.auditPendingBadge}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-1 type-caption text-ink-muted">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-ink-subtle" />
              {f.auditExpiringBadge}
            </span>
          </div>
        </div>

        <Stepper aria-label={f.auditSectionTitle}>
          {f.auditSteps.map((s) => (
            <StepperItem key={s.step} step={s.step} label={s.label} state={s.state} />
          ))}
        </Stepper>

        <DataRow label={f.auditRuleLabel} value={f.auditRuleValue} />
      </section>

      {/* 上传 / 导入资料抽屉（Portal 挂载 UploadDropzone，不向主树初始注入 input） */}
      <Sheet open={uploadOpen} onOpenChange={setUploadOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={uploadFocus.restoreFocus} className="w-full max-w-lg gap-4 p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{f.uploadSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{f.uploadSheet.description}</SheetDescription>
          </SheetHeader>
          {uploadOpen ? <IntakeSelection copy={f.uploadSheet} /> : null}
          <DataRow label={f.uploadSheet.formatsLabel} value={f.uploadSheet.formatsValue} />
        </SheetContent>
      </Sheet>

      {/* D36 批量复核抽屉 */}
      <Sheet open={auditOpen} onOpenChange={setAuditOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={auditFocus.restoreFocus} className="w-full max-w-2xl gap-5 p-6">
          <Breadcrumb aria-label={f.auditSheet.title}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/facts">{f.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{f.auditSheet.breadcrumb}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{f.auditSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{f.auditSheet.description}</SheetDescription>
          </SheetHeader>

          <DataRow label={f.auditSheet.ironRuleTitle} value={f.auditSheet.ironRuleBody} />

          <div className="rounded-[var(--radius-card)] border border-line bg-canvas p-6 text-center">
            <p className="type-body-strong text-ink">{f.auditSheet.emptyTitle}</p>
            <p className="mt-1 type-body text-ink-muted">{f.auditSheet.emptyBody}</p>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
