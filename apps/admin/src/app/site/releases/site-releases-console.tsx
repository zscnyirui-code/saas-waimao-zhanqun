'use client'

import Link from 'next/link'
import { type FormEvent, useId, useRef, useState } from 'react'
import publishEn from '@/app/editor/publish-messages/en.json'
import publishZhCN from '@/app/editor/publish-messages/zh-CN.json'
import { DraftNoticeList, useDraftNotices } from '@/components/publish-draft-notices'
import { FixPlaceLink, type PublishNoticeView, publishNoticesOf } from '@/components/publish-notices'
import { Button } from '@/components/ui/button'
import receiptEn from './delivery-receipt-messages.en.json'
import receiptZhCN from './delivery-receipt-messages.zh-CN.json'
import { type DeliveryReceiptView, deriveDeliveryReceipt, reconcileLiveVersionAfterReadback } from './delivery-receipt-model'
import { QaReportDrawer, type QaReportDrawerTarget } from './qa-report-drawer'
import {
  COMMON_SCHEDULE_TIMEZONES,
  DEFAULT_SCHEDULE_TIMEZONE,
  formatScheduledDisplay,
  type ScheduleValidationField,
  type ScheduleValidationReason,
  validateScheduledWindow,
} from './release-schedule'
import { rollbackWords } from './rollback-words'
import { ScheduledPublishPanel } from './scheduled-publish-panel'
import type { ScheduledPublishView } from './scheduled-publish-view'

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
  /** false: published before versions kept their menu and languages */
  readonly recordsSite?: boolean
  readonly smokeStatus?: 'VERIFYING' | 'PASSED' | 'ROLLED_BACK' | null
}

export interface SiteReleasesSnapshotView {
  readonly publicHost?: string
  /** null: no target is set up */
  readonly cnameTarget?: string | null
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

// said in words by the message: the code would mean nothing to a merchant
const CERTIFICATION_CODES: ReadonlySet<string> = new Set(['unchecked_certification_claim', 'certification_mention'])
// a sentence that already says what to do: the code would mean nothing to a merchant
const SAID_IN_WORDS: ReadonlySet<string> = new Set([...CERTIFICATION_CODES, 'rollback_changed_fact'])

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
    translationBlockedTitle: '未发布：有页面还没有译文（当前线上版本保持不变）',
    openLanguages: '到网站语言补译文',
    openFactsFix: '前往事实账本核验',
    openPagesFix: '打开页面',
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
    errorGeneric: '发布操作暂未完成，请核对站点初始化状态与权限后重试。',
    brandSitesFailed: '新版本已上线，但以下品牌站未能更新，仍显示之前的内容：{names}。请到品牌页检查后再发布一次。',
    schedule: {
      heading: '定时发布排期',
      badge: '本地排期预览 · 待接调度接口',
      desc: '可选择未来 5 分钟至 30 天内的发布窗口与目标 IANA 时区。当前仅在浏览器本地校验与预览排期，后台定时调度器接口待接入；正式上线请使用上方“立即发布新版本”。',
      dateLabel: '发布日期',
      timeLabel: '发布时间（24 小时制）',
      tzLabel: '目标 IANA 时区',
      noteLabel: '排期说明（选填）',
      notePlaceholder: '例如：避开欧美工作日高峰期上线春季新品页',
      submitBtn: '登记本地排期预览',
      cancelBtn: '取消排期',
      previewTag: '本地排期预览（尚未写入服务端调度队列）',
      previewZoneLabel: '所选时区时间',
      previewUtcLabel: 'UTC 基准时间',
      previewNoteLabel: '排期说明',
      dstHint: '所选时间落在夏令时跳变区间，已自动按目标时区顺延至有效时刻。',
      registeredNotice: '已登记本地定时发布排期预览。后台自动调度接口待接入，不会在到期时自动上线，请届时以正式发布回执为准。',
      cancelledNotice: '已取消当前本地定时发布排期预览。',
      errors: {
        empty_date: '请选择预约发布日期。',
        empty_time: '请选择预约发布时间。',
        invalid_datetime: '日期或时间格式无效，请重新选择。',
        invalid_timezone: '请选择有效的 IANA 时区。',
        past_or_too_soon: '预约时间须晚于当前时间至少 5 分钟，不能选择过去时间。',
        too_far: '预约发布窗口不能超过未来 30 天。',
      } satisfies Record<ScheduleValidationReason, string>,
    },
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
    translationBlockedTitle: 'Not published: some pages are not translated (current live site unchanged)',
    openLanguages: 'Translate them under Site → Languages',
    openFactsFix: 'Open Fact Ledger to resolve',
    openPagesFix: 'Open pages',
    inspectQa: 'View QA Report',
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
    errorGeneric: 'Could not complete release action. Verify site setup and publish permissions.',
    brandSitesFailed:
      'The release is live, but these brand sites could not be updated and still show their earlier content: {names}. Check them on the Brands page, then publish again.',
    schedule: {
      heading: 'Scheduled Publish Window',
      badge: 'Local preview · scheduler pending',
      desc: 'Choose a publish window between 5 minutes and 30 days ahead in an explicit IANA time zone. Windows are validated and previewed locally while the backend scheduler API is pending; use “Publish new release” above for live releases.',
      dateLabel: 'Publish date',
      timeLabel: 'Publish time (24h)',
      tzLabel: 'Target IANA time zone',
      noteLabel: 'Release note (optional)',
      notePlaceholder: 'e.g. Launch spring industrial lighting series outside peak buyer hours',
      submitBtn: 'Preview scheduled window',
      cancelBtn: 'Cancel schedule',
      previewTag: 'Local schedule preview (not yet persisted to backend scheduler)',
      previewZoneLabel: 'Target time zone',
      previewUtcLabel: 'UTC reference',
      previewNoteLabel: 'Release note',
      dstHint: 'Selected wall-clock time fell in a DST transition gap and was adjusted to the next valid instant.',
      registeredNotice:
        'Scheduled publish window saved as a local preview. Automated scheduler execution is pending backend wiring and will not auto-publish; use live release above when ready.',
      cancelledNotice: 'Local scheduled publish preview cancelled.',
      errors: {
        empty_date: 'Select a scheduled publish date.',
        empty_time: 'Select a scheduled publish time.',
        invalid_datetime: 'Invalid date or time format. Please choose again.',
        invalid_timezone: 'Select a valid IANA time zone.',
        past_or_too_soon: 'Scheduled time must be at least 5 minutes in the future (past times are not allowed).',
        too_far: 'Scheduled window cannot be more than 30 days ahead.',
      } satisfies Record<ScheduleValidationReason, string>,
    },
  },
} as const

export function SiteReleasesConsole({
  locale,
  initialSnapshot = null,
  canPublish = true,
  initialSchedule = null,
  askDraftNotices = false,
  outdatedNotice = null,
  siteHostname = null,
}: {
  /** set by the page: read what the next publish will say */
  readonly askDraftNotices?: boolean
  readonly locale: string
  readonly canPublish?: boolean
  readonly initialSnapshot?: SiteReleasesSnapshotView | null
  /** null: no database behind this page, so only the clearly labelled local preview is offered */
  readonly initialSchedule?: ScheduledPublishView | null
  /** shown until this page publishes or rolls back: the live pages use older templates */
  readonly outdatedNotice?: string | null
  /** where publishing puts this workspace's site */
  readonly siteHostname?: string | null
}) {
  const lang: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const t = COPY[lang]

  const [snapshot, setSnapshot] = useState<SiteReleasesSnapshotView | null>(initialSnapshot)
  const [outdated, setOutdated] = useState(outdatedNotice)
  const [busy, setBusy] = useState(false)
  const [published, setPublished] = useState(0)
  const draftNotices = useDraftNotices(lang, { enabled: askDraftNotices && canPublish, version: published })
  const [reconciling, setReconciling] = useState(false)
  const [reconcileState, setReconcileState] = useState<{
    readonly kind: 'verified' | 'drift'
    readonly version: number | null
  } | null>(null)
  const [qaBlockers, setQaBlockers] = useState<readonly QaBlockerFinding[]>([])
  const [drawerTarget, setDrawerTarget] = useState<QaReportDrawerTarget | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [failedBrandSites, setFailedBrandSites] = useState<readonly string[]>([])
  const [notices, setNotices] = useState<readonly PublishNoticeView[]>([])
  const [publishedVersion, setPublishedVersion] = useState<number | null>(null)
  const [rolledBack, setRolledBack] = useState<{ readonly version: number; readonly from: number | null; readonly recordsSite: boolean } | null>(null)
  const publishCopy = lang === 'en' ? publishEn : publishZhCN
  const rollback = rollbackWords(lang)
  const rollbackScopeId = useId()
  const rollbackKeepsId = useId()
  const qaTriggerRef = useRef<HTMLElement | null>(null)

  const releases = snapshot?.releases ?? []
  const untranslatedBlock = qaBlockers.some((f) => f.code === 'translation_missing')
  const someRecordSite = releases.some((r) => r.status === 'SUPERSEDED' && r.recordsSite !== false)
  const changedFigureBlock = qaBlockers.some((f) => f.code === 'rollback_changed_fact')
  const currentLive =
    releases.find((r) => snapshot?.site?.currentReleaseId && r.id === snapshot.site.currentReleaseId) ?? releases.find((r) => r.status === 'LIVE') ?? null
  const deliveryReceipt = deriveDeliveryReceipt(snapshot)

  function applyPromotedRelease(promoted: SiteReleaseRowView) {
    setReconcileState(null)
    setOutdated(null)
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
        ...(prev?.publicHost ? { publicHost: prev.publicHost } : {}),
        ...(prev?.cnameTarget !== undefined ? { cnameTarget: prev.cnameTarget } : {}),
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

  async function handleReconcileLive() {
    if (reconciling || busy) return
    const expectedVersion = deliveryReceipt.liveVersion
    const expectedId = deliveryReceipt.liveReleaseId
    setReconciling(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/releases', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) {
        setErrorMsg(t.errorGeneric)
        return
      }
      const freshData = (await res.json()) as SiteReleasesSnapshotView
      const recon = reconcileLiveVersionAfterReadback(expectedVersion, expectedId, freshData)
      setSnapshot(freshData)
      setReconcileState({
        kind: recon.consistent ? 'verified' : 'drift',
        version: recon.liveVersion,
      })
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setReconciling(false)
    }
  }

  async function handlePublish() {
    if (busy) return
    setBusy(true)
    setErrorMsg(null)
    setQaBlockers([])
    setFailedBrandSites([])
    setNotices([])
    setPublishedVersion(null)
    setRolledBack(null)
    try {
      const res = await fetch('/api/releases', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: lang }),
      })
      const payload = (await res.json().catch(() => null)) as
        | { ok: true; release: SiteReleaseRowView; failedBrandSites?: string[]; notices?: unknown }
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
      setPublishedVersion(payload.release.version)
      setFailedBrandSites(payload.failedBrandSites ?? [])
      setNotices(publishNoticesOf(payload.notices))
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setPublished((n) => n + 1)
      setBusy(false)
    }
  }

  async function handleRollback(releaseId: string) {
    if (busy) return
    setBusy(true)
    setErrorMsg(null)
    setQaBlockers([])
    setFailedBrandSites([])
    setNotices([])
    setPublishedVersion(null)
    setRolledBack(null)
    try {
      const res = await fetch(`/api/releases/${releaseId}/rollback`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const payload = (await res.json().catch(() => null)) as
        | { ok: true; release: SiteReleaseRowView; failedBrandSites?: string[] }
        | { ok: false; findings?: QaBlockerFinding[] }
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
      setRolledBack({
        version: payload.release.version,
        from: payload.release.rollbackOfVersion,
        recordsSite: releases.find((r) => r.id === releaseId)?.recordsSite !== false,
      })
      setFailedBrandSites(payload.failedBrandSites ?? [])
    } catch {
      setErrorMsg(t.errorGeneric)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-site-releases-console="" className="space-y-5">
      {outdated ? (
        <p data-outdated-templates="" role="status" className="rounded-[var(--radius-card)] border border-line bg-warn-soft p-4 text-sm text-warn">
          {outdated}
        </p>
      ) : null}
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
            {canPublish ? (
              <Button type="button" data-release-action="publish" className="min-h-11" disabled={busy} onClick={() => void handlePublish()}>
                {busy ? t.publishing : t.publishAction}
              </Button>
            ) : null}
          </div>
        </div>
        <DraftNoticeList locale={lang} state={draftNotices} />
        {canPublish ? null : (
          <p data-publish-role-note="" className="text-sm text-ink-muted">
            {lang === 'en'
              ? 'Only a workspace owner, an admin, or an editor granted publishing can publish or roll back.'
              : '只有工作区所有者、管理员，或获得发布授权的编辑可以发布和回滚。'}
          </p>
        )}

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

        {publishedVersion !== null ? (
          <div
            role="status"
            data-publish-status="ok"
            className="space-y-1.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-3 text-sm text-ok"
          >
            <p className="font-medium">{publishCopy.okTitle.replace('{version}', String(publishedVersion))}</p>
            {siteHostname ? (
              <>
                <p className="break-all font-mono text-xs text-ink-muted">{publishCopy.activeHostname.replace('{hostname}', siteHostname)}</p>
                <Button asChild className="min-h-11">
                  <a data-publish-open-site="" href={`https://${siteHostname}`} target="_blank" rel="noopener">
                    {publishCopy.openSite}
                  </a>
                </Button>
              </>
            ) : null}
          </div>
        ) : null}

        {qaBlockers.length > 0 ? (
          <div
            role="alert"
            data-release-qa-blocker=""
            className="space-y-2 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-4 text-xs text-danger"
          >
            <p className="font-semibold">{untranslatedBlock ? t.translationBlockedTitle : t.qaBlockedTitle}</p>
            <ul className="list-disc space-y-1 pl-5">
              {qaBlockers.map((finding) => (
                <li key={finding.id}>
                  {untranslatedBlock || SAID_IN_WORDS.has(finding.code) ? null : (
                    <>
                      <span className="font-mono font-medium">{finding.code}</span>:{' '}
                    </>
                  )}
                  {finding.message}
                  {CERTIFICATION_CODES.has(finding.code) && finding.fixUrl ? <FixPlaceLink href={finding.fixUrl} locale={lang} /> : null}
                </li>
              ))}
            </ul>
            <div>
              <Link
                href={untranslatedBlock ? '/site/languages' : changedFigureBlock ? '/site/pages' : '/facts'}
                className="inline-flex min-h-11 items-center font-medium text-brand underline"
              >
                {untranslatedBlock ? t.openLanguages : changedFigureBlock ? t.openPagesFix : t.openFactsFix}
              </Link>
            </div>
          </div>
        ) : null}

        {notices.map((notice) => (
          <p
            key={notice.text}
            role="alert"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn [overflow-wrap:anywhere]"
          >
            {notice.text}
            {notice.href ? <FixPlaceLink href={notice.href} locale={lang} /> : null}
          </p>
        ))}

        {failedBrandSites.length > 0 ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn [overflow-wrap:anywhere]">
            {t.brandSitesFailed.replace('{names}', () => failedBrandSites.join(lang === 'en' ? ', ' : '、'))}
          </p>
        ) : null}

        {errorMsg ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger px-3 py-2 text-xs text-danger">
            {errorMsg}
          </p>
        ) : null}
      </section>

      <DeliveryReceiptSection
        lang={lang}
        receipt={deliveryReceipt}
        reconciling={reconciling}
        reconcileState={reconcileState}
        onReconcile={() => void handleReconcileLive()}
      />

      {initialSchedule ? (
        <ScheduledPublishPanel lang={lang} initialView={initialSchedule} draftNotices={<DraftNoticeList locale={lang} state={draftNotices} />} />
      ) : (
        <ScheduledPublishSection lang={lang} />
      )}

      <section
        aria-labelledby="release-history-heading"
        className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <h2 id="release-history-heading" className="type-h2 text-ink">
          {t.historyHeading}
        </h2>
        {canPublish && releases.some((r) => r.status === 'SUPERSEDED') ? (
          <p id={rollbackScopeId} data-rollback-scope="" className="text-sm text-ink-muted">
            {rollbackWords(lang, someRecordSite).scope}
          </p>
        ) : null}
        {rolledBack ? (
          <div
            role="status"
            data-rollback-status="ok"
            className="space-y-1.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-3 text-sm text-ink"
          >
            <p className="font-medium text-ok">{rollback.live(rolledBack.version, rolledBack.from)}</p>
            <p>{rollbackWords(lang, rolledBack.recordsSite).drafts}</p>
            {siteHostname ? (
              <Button asChild className="min-h-11">
                <a href={`https://${siteHostname}`} target="_blank" rel="noopener">
                  {publishCopy.openSite}
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}
        <div className="relative overflow-x-auto rounded-[var(--radius-control)] border border-line">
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
                            className="min-h-11"
                            data-release-action="inspect-qa"
                            data-release-id={rel.id}
                            onClick={(event) => {
                              qaTriggerRef.current = event.currentTarget
                              setDrawerTarget({ releaseId: rel.id, version: rel.version, releaseStatus: rel.status })
                            }}
                          >
                            {t.inspectQa}
                            <span className="sr-only"> v{rel.version}</span>
                          </Button>
                          {canPublish && canRollback ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="min-h-11"
                              data-release-action="rollback"
                              data-release-id={rel.id}
                              aria-describedby={
                                someRecordSite && rel.recordsSite === false ? `${rollbackScopeId} ${rollbackKeepsId}-${rel.id}` : rollbackScopeId
                              }
                              disabled={busy}
                              onClick={() => void handleRollback(rel.id)}
                            >
                              {t.rollbackAction}
                            </Button>
                          ) : null}
                          {canPublish && canRollback && someRecordSite && rel.recordsSite === false ? (
                            <span id={`${rollbackKeepsId}-${rel.id}`} className="text-xs text-ink-muted">
                              {rollback.keeps}
                            </span>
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
      </section>

      <QaReportDrawer
        locale={lang}
        open={drawerTarget !== null}
        target={drawerTarget}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDrawerTarget(null)
        }}
        returnFocusRef={qaTriggerRef}
      />
    </div>
  )
}

function DeliveryReceiptSection({
  lang,
  receipt,
  reconciling,
  reconcileState,
  onReconcile,
}: {
  readonly lang: 'zh-CN' | 'en'
  readonly receipt: DeliveryReceiptView
  readonly reconciling: boolean
  readonly reconcileState: { readonly kind: 'verified' | 'drift'; readonly version: number | null } | null
  readonly onReconcile: () => void
}) {
  const r = (lang === 'en' ? receiptEn : receiptZhCN).receipt
  const headingId = useId()
  const [copyReceipt, setCopyReceipt] = useState<{
    readonly kind: 'preview_url' | 'dns_cname'
    readonly message: string
  } | null>(null)

  const handleCopy = async (kind: 'preview_url' | 'dns_cname', rawValue: string) => {
    const template = kind === 'dns_cname' ? r.copy.receiptDns : r.copy.receiptPreview
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(rawValue)
        setCopyReceipt({ kind, message: template.replace('{value}', rawValue) })
        return
      }
    } catch {
      // Clipboard write rejected by browser policy; surface deterministic manual copy value.
    }
    setCopyReceipt({ kind, message: r.copy.receiptManual.replace('{value}', rawValue) })
  }

  const phaseBadgeText =
    receipt.phase === 'smoke_rolled_back'
      ? r.phases.smoke_rolled_back.badge.replace('{version}', String(receipt.revertedToVersion ?? '—'))
      : receipt.phase === 'smoke_verifying'
        ? r.phases.smoke_verifying.badge
        : receipt.phase === 'live_verified'
          ? r.phases.live_verified.badge
          : r.phases.idle.badge

  const phaseBadgeTone =
    receipt.phase === 'live_verified'
      ? 'bg-ok-soft text-ok'
      : receipt.phase === 'smoke_rolled_back'
        ? 'bg-warn-soft text-warn'
        : receipt.phase === 'smoke_verifying'
          ? 'bg-info-soft text-info'
          : 'bg-surface-muted text-ink-muted'

  const phaseSummaryText =
    receipt.phase === 'smoke_verifying'
      ? receipt.liveVersion !== null
        ? r.phases.smoke_verifying.summaryWithLive
            .replace('{verifyingVersion}', String(receipt.verifyingVersion ?? '—'))
            .replace('{liveVersion}', String(receipt.liveVersion))
        : r.phases.smoke_verifying.summaryFirst.replace('{verifyingVersion}', String(receipt.verifyingVersion ?? '—'))
      : receipt.phase === 'live_verified'
        ? r.phases.live_verified.summary.replace('{liveVersion}', String(receipt.liveVersion ?? '—'))
        : receipt.phase === 'idle'
          ? r.phases.idle.summary
          : null

  const { cnameTarget } = receipt.tls
  const previewTargetValue = receipt.tls.previewHost ? `https://${receipt.tls.previewHost}` : null

  return (
    <section
      aria-labelledby={headingId}
      data-delivery-receipt-card=""
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="type-h2 text-ink">
              {r.heading}
            </h2>
            <span
              data-delivery-smoke-phase={receipt.phase}
              className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium ${phaseBadgeTone}`}
            >
              {phaseBadgeText}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-ink-muted">{r.subtitle}</p>
        </div>
      </div>

      {phaseSummaryText ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-xs text-ink">{phaseSummaryText}</p>
      ) : null}

      {receipt.phase === 'smoke_rolled_back' && receipt.revertedToVersion !== null ? (
        <div data-smoke-rollback-alert="" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4 text-xs">
          <div className="space-y-1">
            <p className="font-semibold text-warn">{r.phases.smoke_rolled_back.title.replace('{version}', String(receipt.revertedToVersion))}</p>
            <p className="text-ink [overflow-wrap:anywhere]">
              {r.phases.smoke_rolled_back.summary
                .replace('{failedVersion}', String(receipt.failedCandidateVersion ?? '—'))
                .replace('{version}', String(receipt.revertedToVersion))}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" data-delivery-action="reconcile-live" disabled={reconciling} onClick={onReconcile} className="min-h-11">
              {reconciling ? r.phases.smoke_rolled_back.reconciling : r.phases.smoke_rolled_back.reconcileAction}
            </Button>
          </div>
          {reconcileState ? (
            <p
              role="status"
              data-delivery-reconcile-status={reconcileState.kind}
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs font-medium text-ok"
            >
              {reconcileState.kind === 'verified'
                ? r.phases.smoke_rolled_back.reconciledOk.replace('{version}', String(reconcileState.version ?? receipt.revertedToVersion))
                : r.phases.smoke_rolled_back.reconciledDrift}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <p className="text-xs text-ink-muted">{r.tls.label}</p>
          <p data-delivery-tls-status={receipt.tls.state} className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
            {r.tls.states[receipt.tls.state]}
          </p>
          <p className="type-caption text-ink-muted">{r.tls.honestNote}</p>
          <div>
            <Button asChild variant="outline" size="sm" className="min-h-11">
              <Link href="/site/domains">{r.tls.manageDomains}</Link>
            </Button>
          </div>
        </div>

        <div data-delivery-locale-summary="" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <p className="text-xs text-ink-muted">{r.locales.label}</p>
          <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
            {receipt.localeSummary.enabledLocales.length > 0 ? receipt.localeSummary.enabledLocales.join(', ') : r.locales.noLocales}
          </p>
          <dl className="space-y-1 text-xs text-ink-muted">
            <div className="flex items-center justify-between gap-2">
              <dt>{r.locales.defaultLabel}</dt>
              <dd className="font-medium text-ink">{receipt.localeSummary.defaultLocale ?? '—'}</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt>{r.locales.draftPagesLabel}</dt>
              <dd className="font-medium tabular-nums text-ink">{receipt.localeSummary.draftPageCount}</dd>
            </div>
          </dl>
          {receipt.localeSummary.enabledCount > 0 ? (
            <p className="type-caption text-ink-muted">
              {r.locales.syncedSummary
                .replace('{syncedCount}', String(receipt.localeSummary.syncedLocales.length))
                .replace('{enabledCount}', String(receipt.localeSummary.enabledCount))}
            </p>
          ) : null}
        </div>

        <div data-delivery-copy-panel="" className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <p className="text-xs text-ink-muted">{r.copy.label}</p>
          <dl className="min-w-0 space-y-1 text-xs">
            <div className="min-w-0">
              <dt className="text-ink-muted">{r.copy.previewHostLabel}</dt>
              <dd className="font-mono text-ink [overflow-wrap:anywhere]">{receipt.tls.previewHost ?? '—'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-muted">{r.copy.cnameTargetLabel}</dt>
              <dd className="font-mono text-ink [overflow-wrap:anywhere]">{receipt.tls.cnameTarget ?? r.copy.cnameNotSetUp}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center gap-2">
            {previewTargetValue ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-delivery-action="copy-preview"
                className="min-h-11"
                onClick={() => void handleCopy('preview_url', previewTargetValue)}
              >
                {r.copy.copyPreviewBtn}
              </Button>
            ) : null}
            {cnameTarget ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-delivery-action="copy-dns"
                className="min-h-11"
                onClick={() => void handleCopy('dns_cname', cnameTarget)}
              >
                {r.copy.copyDnsBtn}
              </Button>
            ) : null}
          </div>
          {copyReceipt ? (
            <p
              role="status"
              data-delivery-copy-receipt={copyReceipt.kind}
              className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-2.5 py-1.5 type-caption text-info [overflow-wrap:anywhere]"
            >
              {copyReceipt.message}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  )
}

interface LocalSchedulePlan {
  readonly scheduledAtIso: string
  readonly timeZone: string
  readonly note: string
  readonly dstAdjusted: boolean
}

function ScheduledPublishSection({ lang }: { readonly lang: 'zh-CN' | 'en' }) {
  const s = COPY[lang].schedule
  const [dateValue, setDateValue] = useState('')
  const [timeValue, setTimeValue] = useState('')
  const [timeZone, setTimeZone] = useState<string>(DEFAULT_SCHEDULE_TIMEZONE)
  const [noteValue, setNoteValue] = useState('')
  const [errorState, setErrorState] = useState<{ readonly reason: ScheduleValidationReason; readonly field: ScheduleValidationField } | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [plan, setPlan] = useState<LocalSchedulePlan | null>(null)

  const headingId = useId()
  const dateId = useId()
  const timeId = useId()
  const tzId = useId()
  const noteId = useId()
  const errorId = useId()

  const dateRef = useRef<HTMLInputElement>(null)
  const timeRef = useRef<HTMLInputElement>(null)
  const tzRef = useRef<HTMLSelectElement>(null)

  const focusField = (field: ScheduleValidationField) => {
    if (field === 'date') dateRef.current?.focus()
    else if (field === 'time') timeRef.current?.focus()
    else tzRef.current?.focus()
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = validateScheduledWindow({
      date: dateValue,
      time: timeValue,
      timeZone,
    })
    if (!result.ok) {
      setErrorState({ reason: result.reasonCode, field: result.field })
      setStatusNotice(null)
      focusField(result.field)
      return
    }
    setErrorState(null)
    setPlan({
      scheduledAtIso: result.scheduledAtIso,
      timeZone: result.timeZone,
      note: noteValue.trim(),
      dstAdjusted: result.dstAdjusted,
    })
    setStatusNotice(s.registeredNotice)
  }

  const handleCancel = () => {
    setPlan(null)
    setErrorState(null)
    setStatusNotice(s.cancelledNotice)
  }

  const inputBase =
    'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-invalid:border-danger'

  return (
    <section
      aria-labelledby={headingId}
      data-release-schedule-panel=""
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="type-h2 text-ink">
              {s.heading}
            </h2>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption text-warn">{s.badge}</span>
          </div>
          <p className="text-xs leading-relaxed text-ink-muted">{s.desc}</p>
        </div>
      </div>

      {errorState ? (
        <p id={errorId} role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
          {s.errors[errorState.reason]}
        </p>
      ) : null}

      {statusNotice ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3.5 py-2.5 text-xs text-info">
          {statusNotice}
        </p>
      ) : null}

      {plan ? (
        <div data-schedule-preview="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 type-caption text-warn">{s.previewTag}</span>
            <Button type="button" variant="outline" data-schedule-action="cancel" className="min-h-11" onClick={handleCancel}>
              {s.cancelBtn}
            </Button>
          </div>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs text-ink-muted">
                {s.previewZoneLabel} ({plan.timeZone})
              </dt>
              <dd className="mt-0.5 font-medium text-ink tabular-nums [overflow-wrap:anywhere]">
                {formatScheduledDisplay(plan.scheduledAtIso, plan.timeZone, lang)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-ink-muted">{s.previewUtcLabel}</dt>
              <dd className="mt-0.5 font-mono text-xs font-medium text-ink tabular-nums [overflow-wrap:anywhere]">{plan.scheduledAtIso}</dd>
            </div>
            {plan.note ? (
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-xs text-ink-muted">{s.previewNoteLabel}</dt>
                <dd className="mt-0.5 text-sm text-ink [overflow-wrap:anywhere]">{plan.note}</dd>
              </div>
            ) : null}
          </dl>
          {plan.dstAdjusted ? <p className="text-xs text-warn">{s.dstHint}</p> : null}
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={dateId} className="block text-sm font-medium text-ink">
              {s.dateLabel}
            </label>
            <input
              ref={dateRef}
              id={dateId}
              name="scheduleDate"
              type="date"
              required
              value={dateValue}
              aria-invalid={errorState?.field === 'date' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'date' ? errorId : undefined}
              onChange={(event) => {
                setDateValue(event.target.value)
                if (errorState) setErrorState(null)
              }}
              className={inputBase}
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={timeId} className="block text-sm font-medium text-ink">
              {s.timeLabel}
            </label>
            <input
              ref={timeRef}
              id={timeId}
              name="scheduleTime"
              type="time"
              required
              value={timeValue}
              aria-invalid={errorState?.field === 'time' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'time' ? errorId : undefined}
              onChange={(event) => {
                setTimeValue(event.target.value)
                if (errorState) setErrorState(null)
              }}
              className={inputBase}
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={tzId} className="block text-sm font-medium text-ink">
              {s.tzLabel}
            </label>
            <select
              ref={tzRef}
              id={tzId}
              name="scheduleTimeZone"
              value={timeZone}
              aria-invalid={errorState?.field === 'timeZone' ? 'true' : 'false'}
              aria-describedby={errorState?.field === 'timeZone' ? errorId : undefined}
              onChange={(event) => {
                setTimeZone(event.target.value)
                if (errorState) setErrorState(null)
              }}
              className={inputBase}
            >
              {COMMON_SCHEDULE_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0 space-y-1.5 md:col-span-3">
            <label htmlFor={noteId} className="block text-sm font-medium text-ink">
              {s.noteLabel}
            </label>
            <input
              id={noteId}
              name="scheduleNote"
              type="text"
              maxLength={160}
              value={noteValue}
              placeholder={s.notePlaceholder}
              onChange={(event) => setNoteValue(event.target.value)}
              className={inputBase}
            />
          </div>

          <div className="md:col-span-3">
            <Button type="submit" data-schedule-action="submit" className="min-h-11">
              {s.submitBtn}
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}
