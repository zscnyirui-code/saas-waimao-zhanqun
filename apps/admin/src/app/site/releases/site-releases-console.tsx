'use client'

import Link from 'next/link'
import { useState } from 'react'
import { Button } from '@/components/ui/button'

export interface SiteReleaseRowView {
  readonly id: string
  readonly version: number
  readonly status: string
  readonly qaStatus: string | null
  readonly blockingCount: number
  readonly warningCount: number
  readonly rollbackOfId: string | null
  readonly rollbackOfVersion: number | null
  readonly publishedAt: string | null
  readonly createdAt: string
}

export interface SiteReleasesSnapshotView {
  readonly site: {
    readonly id: string
    readonly defaultLocale: string
    readonly locales: readonly string[]
    readonly currentReleaseId: string | null
    readonly draftPageCount: number
  } | null
  readonly releases: readonly SiteReleaseRowView[]
}

interface QaBlockerFinding {
  readonly id: string
  readonly severity: string
  readonly code: string
  readonly message: string
  readonly fixUrl?: string
}

const COPY = {
  'zh-CN': {
    consoleTitle: '正式版本发布与回滚控制台',
    consoleSubtitle: '每次发布均在数据库执行已确认事实与 UTC 到期质检；质检阻断时保留失败记录与报告，不影响当前线上站点。',
    currentLiveLabel: '当前线上版本',
    noLiveYet: '尚未上线版本',
    draftPagesLabel: '已保存草稿页数',
    localesLabel: '站点启用语言',
    loadAction: '刷新发布记录',
    publishAction: '立即发布新版本',
    publishing: '正在执行质检与发布…',
    qaBlockedTitle: '发布被数据库质检阻断（当前线上版本保持不变）',
    openFactsFix: '前往事实账本核验',
    inspectQa: '查看质检报告',
    rollbackAction: '回滚到此版本',
    rollbackTag: '回滚自',
    historyHeading: '版本发布历史',
    colVersion: '版本',
    colStatus: '版本状态',
    colQa: '质检结果',
    colPublishedAt: '上线时间',
    colActions: '操作',
    emptyTitle: '暂无发布版本记录',
    emptyBody: '点击上方“立即发布新版本”将当前草稿与已上架商品提交数据库受控质检。',
    qaReportHeading: '版本质检报告明细',
    qaPassedEmpty: '全部数据库事实绑定与到期检查均已通过，零阻断项。',
    errorGeneric: '发布操作暂未完成，请核对站点初始化状态与权限后重试。',
  },
  en: {
    consoleTitle: 'Production Release & Rollback Console',
    consoleSubtitle:
      'Every release runs database fact confirmation and UTC expiry QA checks. Blocked candidates preserve their QA report without affecting the live storefront.',
    currentLiveLabel: 'Current live version',
    noLiveYet: 'No live release yet',
    draftPagesLabel: 'Saved draft pages',
    localesLabel: 'Enabled site locales',
    loadAction: 'Load release history',
    publishAction: 'Publish new release',
    publishing: 'Running QA & publishing…',
    qaBlockedTitle: 'Release blocked by database QA gate (current live site unchanged)',
    openFactsFix: 'Open Fact Ledger to resolve',
    inspectQa: 'Inspect QA report',
    rollbackAction: 'Roll back to this version',
    rollbackTag: 'Rollback of',
    historyHeading: 'Release History',
    colVersion: 'Version',
    colStatus: 'Status',
    colQa: 'QA Gate',
    colPublishedAt: 'Published At',
    colActions: 'Actions',
    emptyTitle: 'No release history yet',
    emptyBody: 'Select “Publish new release” above to run database QA checks and promote your storefront.',
    qaReportHeading: 'Release QA Report Details',
    qaPassedEmpty: 'All database fact bindings and UTC expiry checks passed with zero blockers.',
    errorGeneric: 'Could not complete release action. Verify site setup and publish permissions.',
  },
} as const

export function SiteReleasesConsole({
  locale,
  initialSnapshot = null,
}: {
  readonly locale: string
  readonly initialSnapshot?: SiteReleasesSnapshotView | null
}) {
  const lang: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const t = COPY[lang]

  const [snapshot, setSnapshot] = useState<SiteReleasesSnapshotView | null>(initialSnapshot)
  const [busy, setBusy] = useState(false)
  const [qaBlockers, setQaBlockers] = useState<readonly QaBlockerFinding[]>([])
  const [inspectedReport, setInspectedReport] = useState<{
    readonly releaseId: string
    readonly status: string
    readonly findings: readonly QaBlockerFinding[]
  } | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const releases = snapshot?.releases ?? []
  const currentLive =
    releases.find((r) => snapshot?.site?.currentReleaseId && r.id === snapshot.site.currentReleaseId) ?? releases.find((r) => r.status === 'LIVE') ?? null

  function applyPromotedRelease(promoted: SiteReleaseRowView) {
    setSnapshot((prev) => {
      const prevReleases = prev?.releases ?? []
      const updated = [promoted, ...prevReleases.filter((r) => r.id !== promoted.id).map((r) => (r.status === 'LIVE' ? { ...r, status: 'SUPERSEDED' } : r))]
      return {
        site: prev?.site
          ? { ...prev.site, currentReleaseId: promoted.id }
          : {
              id: 'site',
              defaultLocale: lang,
              locales: [lang],
              currentReleaseId: promoted.id,
              draftPageCount: 0,
            },
        releases: updated,
      }
    })
  }

  async function handleRefresh() {
    if (busy) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/releases', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) {
        setErrorMsg(t.errorGeneric)
        return
      }
      const data = (await res.json()) as SiteReleasesSnapshotView
      setSnapshot(data)
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setBusy(false)
    }
  }

  async function handlePublish() {
    if (busy) return
    setBusy(true)
    setErrorMsg(null)
    setQaBlockers([])
    try {
      const res = await fetch('/api/releases', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: lang }),
      })
      const payload = (await res.json().catch(() => null)) as
        | { ok: true; release: SiteReleaseRowView }
        | { ok: false; code?: string; findings?: QaBlockerFinding[] }
        | null

      if (res.status === 422 && payload && payload.ok === false) {
        setQaBlockers(payload.findings ?? [])
        return
      }
      if (!res.ok || !payload || payload.ok !== true) {
        setErrorMsg(t.errorGeneric)
        return
      }
      applyPromotedRelease(payload.release)
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setBusy(false)
    }
  }

  async function handleRollback(releaseId: string) {
    if (busy) return
    setBusy(true)
    setErrorMsg(null)
    setQaBlockers([])
    try {
      const res = await fetch(`/api/releases/${releaseId}/rollback`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const payload = (await res.json().catch(() => null)) as { ok: true; release: SiteReleaseRowView } | { ok: false; findings?: QaBlockerFinding[] } | null
      if (res.status === 422 && payload && payload.ok === false) {
        setQaBlockers(payload.findings ?? [])
        return
      }
      if (!res.ok || !payload || payload.ok !== true) {
        setErrorMsg(t.errorGeneric)
        return
      }
      applyPromotedRelease(payload.release)
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setBusy(false)
    }
  }

  async function handleInspectQa(releaseId: string) {
    if (busy) return
    setBusy(true)
    setErrorMsg(null)
    try {
      const res = await fetch(`/api/releases/${releaseId}/qa-report`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!res.ok) {
        setErrorMsg(t.errorGeneric)
        return
      }
      const data = (await res.json()) as {
        releaseId: string
        report: { status: string; findings: QaBlockerFinding[] } | null
      }
      setInspectedReport({
        releaseId: data.releaseId,
        status: data.report?.status ?? 'PASSED',
        findings: data.report?.findings ?? [],
      })
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-site-releases-console="" className="space-y-5">
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{t.consoleTitle}</h2>
            <p className="text-xs text-ink-muted">{t.consoleSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" data-release-action="refresh" className="min-h-11" disabled={busy} onClick={() => void handleRefresh()}>
              {t.loadAction}
            </Button>
            <Button type="button" data-release-action="publish" className="min-h-11" disabled={busy} onClick={() => void handlePublish()}>
              {busy ? t.publishing : t.publishAction}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{t.currentLiveLabel}</p>
            <p data-release-current-version="" className="mt-1 text-base font-semibold text-ink">
              {currentLive ? `v${currentLive.version} · LIVE` : t.noLiveYet}
            </p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{t.draftPagesLabel}</p>
            <p className="mt-1 text-base font-semibold tabular-nums text-ink">{snapshot?.site?.draftPageCount ?? 0}</p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{t.localesLabel}</p>
            <p className="mt-1 text-base font-semibold text-ink">{snapshot?.site?.locales.join(', ') || '—'}</p>
          </div>
        </div>

        {qaBlockers.length > 0 ? (
          <div
            role="alert"
            data-release-qa-blocker=""
            className="space-y-2 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-4 text-xs text-danger"
          >
            <p className="font-semibold">{t.qaBlockedTitle}</p>
            <ul className="list-disc space-y-1 pl-5">
              {qaBlockers.map((finding) => (
                <li key={finding.id}>
                  <span className="font-mono font-medium">{finding.code}</span>: {finding.message}
                </li>
              ))}
            </ul>
            <div>
              <Link href="/facts" className="inline-flex min-h-9 items-center font-medium text-brand underline">
                {t.openFactsFix}
              </Link>
            </div>
          </div>
        ) : null}

        {errorMsg ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger px-3 py-2 text-xs text-danger">
            {errorMsg}
          </p>
        ) : null}
      </section>

      <section
        aria-labelledby="release-history-heading"
        className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <h2 id="release-history-heading" className="type-h2 text-ink">
          {t.historyHeading}
        </h2>
        <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-[580px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <th scope="col" className="px-4 py-3">
                  {t.colVersion}
                </th>
                <th scope="col" className="px-4 py-3">
                  {t.colStatus}
                </th>
                <th scope="col" className="px-4 py-3">
                  {t.colQa}
                </th>
                <th scope="col" className="px-4 py-3">
                  {t.colPublishedAt}
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  {t.colActions}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {releases.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center">
                    <p className="text-sm font-medium text-ink">{t.emptyTitle}</p>
                    <p className="mt-1 text-xs text-ink-muted">{t.emptyBody}</p>
                  </td>
                </tr>
              ) : (
                releases.map((rel) => {
                  const canRollback = rel.status === 'SUPERSEDED' || (rel.status === 'LIVE' && currentLive?.id !== rel.id)
                  return (
                    <tr key={rel.id} className="hover:bg-surface-hover">
                      <td className="px-4 py-3 font-medium text-ink">
                        <span>v{rel.version}</span>
                        {rel.rollbackOfVersion !== null ? (
                          <span className="ml-2 rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">
                            {t.rollbackTag} v{rel.rollbackOfVersion}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                            rel.status === 'LIVE'
                              ? 'bg-ok-soft text-ok'
                              : rel.status === 'FAILED'
                                ? 'bg-danger-soft text-danger'
                                : 'bg-surface-muted text-ink-muted'
                          }`}
                        >
                          {rel.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-ink-muted">
                        {rel.qaStatus ?? '—'}
                        {rel.blockingCount > 0 ? ` (${rel.blockingCount})` : ''}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums text-ink-muted">{(rel.publishedAt ?? rel.createdAt).slice(0, 19).replace('T', ' ')}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-release-action="inspect-qa"
                            data-release-id={rel.id}
                            disabled={busy}
                            onClick={() => void handleInspectQa(rel.id)}
                          >
                            {t.inspectQa}
                          </Button>
                          {canRollback ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-release-action="rollback"
                              data-release-id={rel.id}
                              disabled={busy}
                              onClick={() => void handleRollback(rel.id)}
                            >
                              {t.rollbackAction}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {inspectedReport ? (
          <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-xs">
            <p className="font-semibold text-ink">
              {t.qaReportHeading} · {inspectedReport.status}
            </p>
            {inspectedReport.findings.length === 0 ? (
              <p className="text-ink-muted">{t.qaPassedEmpty}</p>
            ) : (
              <ul className="list-disc space-y-1 pl-5 text-ink">
                {inspectedReport.findings.map((f) => (
                  <li key={f.id}>
                    [{f.severity}] {f.code}: {f.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>
    </div>
  )
}
