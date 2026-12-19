'use client'

// UI-DX-11 / ADM-PARSE-JOB-PROGRESS-UI：资料抽取进度（W1–W8）、仅重试失败页（POST /api/parse-jobs/[jobId]/retry）与页面可见性感知轮询。
import Link from 'next/link'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  buildFailedPagesRetryRequest,
  canContinueFromStage,
  type EvidenceCandidateItem,
  type EvidenceDecision,
  type ParseFileJobRecord,
  type ParseJobStage,
  type ParsePageStatus,
  type ParseProgressSnapshot,
  selectFailedPagesForRetry,
  shouldPollProgress,
  summarizeParseFiles,
} from './parse-progress-model'

const COPY = {
  'zh-CN': {
    disclosureTitle: '资料抽取进度与失败页重试',
    disclosureHint: '按需展开查看解析记录与失败页重试入口',
    heading: '资料抽取任务进度',
    subtitle: '按文件与页展示已解析、失败与待人工状态；仅重试失败页，已成功页绝不重复消耗额度。',
    pollingActive: '进度轮询运行中（页面隐藏时自动暂停）',
    pollingPaused: '页面已隐藏，进度轮询已自动暂停',
    emptyTitle: '当前暂无进行中的资料抽取任务记录',
    emptyBody: '自动化文档解析模型受外部凭据配置阻塞暂未启用；已有历史任务记录会在此按文件与页展示，并保留失败页重试入口，绝不伪造已解析页数。',
    summaryParsed: '已解析页',
    summaryFailed: '失败页',
    summaryManual: '待人工核对',
    summaryTotal: '总页数',
    progressLabel: '资料抽取完成进度',
    attemptPrefix: '第',
    attemptSuffix: '次尝试',
    pagePrefix: '第',
    pageSuffix: '页',
    pageStatuses: {
      PARSED: '已解析',
      FAILED: '解析失败',
      NEEDS_MANUAL: '待人工',
    } satisfies Record<ParsePageStatus, string>,
    retryFailedBtn: '仅重试失败页',
    retryingBtn: '正在排队重试…',
    retryQueuedPrefix: '已为失败页排队重试（仅含失败页：',
    retryQueuedSuffix: '，已成功页保持不变）。',
    retryError: '失败页重试请求暂未成功，已保留当前失败页状态，请稍后重试。',
    retryForbidden: '当前账号无权发起解析任务重试，原任务状态已保留。',
    evidenceHeading: '候选事实与证据核对',
    evidenceSourcePrefix: '来源：',
    decisions: {
      confirm: '确认',
      skip: '跳过',
      insufficient_evidence: '证据不足',
    } satisfies Record<EvidenceDecision, string>,
    w6Title: '费用已达到停询阈值，资料抽取已暂停',
    w6Body: '为避免超额扣费，系统已自动暂停后续解析与生成步骤。请前往钱包核对额度并充值后再恢复任务。',
    w6WalletCta: '前往钱包查看与充值',
    continueBtn: '继续下一步生成',
    w7Title: '站点草稿已生成（尚未发布上线）',
    w7Body: '当前仅保存为站内草稿，买家站点仍维持原线上状态；请进入编辑器复核后手动发布。',
    w7EditorCta: '前往编辑器复核草稿',
    w8Notice: '任务记录留存说明：每次解析尝试、失败页列表与人工决策均保留在任务记录中，便于追溯与排障。',
  },
  en: {
    disclosureTitle: 'Document Parse Progress & Failed-Page Retry',
    disclosureHint: 'Expand on demand to inspect parse job records and retry failed pages',
    heading: 'Document Parse Job Progress',
    subtitle: 'Tracks parsed, failed, and manual-review status per file and page. Retries only failed pages without re-running succeeded pages.',
    pollingActive: 'Progress polling active (auto-pauses when page is hidden)',
    pollingPaused: 'Page hidden — progress polling paused automatically',
    emptyTitle: 'No active document parse jobs yet',
    emptyBody:
      'Automated document parsing is currently paused pending external model credentials. Existing task records appear here per file and page with failed-page retry; parsed counts are never fabricated.',
    summaryParsed: 'Parsed pages',
    summaryFailed: 'Failed pages',
    summaryManual: 'Needs manual review',
    summaryTotal: 'Total pages',
    progressLabel: 'Document parse completion progress',
    attemptPrefix: 'Attempt',
    attemptSuffix: '',
    pagePrefix: 'Page',
    pageSuffix: '',
    pageStatuses: {
      PARSED: 'Parsed',
      FAILED: 'Failed',
      NEEDS_MANUAL: 'Needs manual',
    } satisfies Record<ParsePageStatus, string>,
    retryFailedBtn: 'Retry failed pages only',
    retryingBtn: 'Queueing retry…',
    retryQueuedPrefix: 'Queued retry for failed pages only (pages: ',
    retryQueuedSuffix: '; succeeded pages untouched).',
    retryError: 'Failed-page retry request did not complete. Current failed page state is preserved.',
    retryForbidden: 'You do not have permission to retry parse jobs. Existing job state is preserved.',
    evidenceHeading: 'Evidence & Candidate Verification',
    evidenceSourcePrefix: 'Source: ',
    decisions: {
      confirm: 'Confirm',
      skip: 'Skip',
      insufficient_evidence: 'Insufficient evidence',
    } satisfies Record<EvidenceDecision, string>,
    w6Title: 'Cost limit reached — parsing paused',
    w6Body: 'To prevent unexpected charges, document parsing and draft generation have paused. Review your wallet balance and top up before resuming.',
    w6WalletCta: 'Open wallet to top up',
    continueBtn: 'Continue generation',
    w7Title: 'Site draft generated (not published live)',
    w7Body: 'Your generated site is stored as an unpublished draft and does not change the live storefront. Review and publish in the Editor.',
    w7EditorCta: 'Review draft in Editor',
    w8Notice: 'Task record retention: Every parse attempt, failed page list, and manual verification choice is retained for audit and troubleshooting.',
  },
} as const

export interface ParseProgressProps {
  readonly locale: string
  readonly initialSnapshot?: ParseProgressSnapshot | null
  readonly pollIntervalMs?: number
  readonly onPollTick?: () => void | Promise<void>
}

export function ParseProgress({ locale, initialSnapshot = null, pollIntervalMs = 5000, onPollTick }: ParseProgressProps) {
  const lang: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const c = COPY[lang]

  const [files, setFiles] = useState<readonly ParseFileJobRecord[]>(initialSnapshot?.files ?? [])
  const [candidates, setCandidates] = useState<readonly EvidenceCandidateItem[]>(initialSnapshot?.candidates ?? [])
  const stage: ParseJobStage = initialSnapshot?.stage ?? 'W1_IDLE'
  const budgetStopReached = Boolean(initialSnapshot?.budgetStopReached || stage === 'W6_BUDGET_STOP')
  const draftPublished = Boolean(initialSnapshot?.draftPublished)

  const [retryingIds, setRetryingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [retryStatus, setRetryStatus] = useState<string | null>(null)
  const [retryError, setRetryError] = useState<string | null>(null)
  const [pollingState, setPollingState] = useState<'idle' | 'active' | 'paused'>('idle')
  const onPollTickRef = useRef(onPollTick)
  onPollTickRef.current = onPollTick

  const headingId = useId()

  useEffect(() => {
    setFiles(initialSnapshot?.files ?? [])
    setCandidates(initialSnapshot?.candidates ?? [])
  }, [initialSnapshot])

  useEffect(() => {
    const activeJobCount = files.length
    const isPollingStage = stage === 'W2_PARSING' || stage === 'W5_GENERATING'
    if (!isPollingStage || activeJobCount === 0 || !onPollTickRef.current) {
      setPollingState('idle')
      return
    }

    let timer: ReturnType<typeof setInterval> | null = null

    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }

    const syncVisibility = () => {
      const visible = typeof document === 'undefined' ? 'visible' : document.visibilityState
      if (shouldPollProgress(visible, stage, activeJobCount)) {
        setPollingState('active')
        if (timer === null) {
          timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            void onPollTickRef.current?.()
          }, pollIntervalMs)
        }
      } else {
        stopTimer()
        setPollingState('paused')
      }
    }

    syncVisibility()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', syncVisibility)
    }
    return () => {
      stopTimer()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', syncVisibility)
      }
    }
  }, [stage, files.length, pollIntervalMs])

  async function handleRetryFailedPages(job: ParseFileJobRecord) {
    const req = buildFailedPagesRetryRequest(job)
    if (!req || retryingIds.has(job.jobId)) return

    setRetryingIds((prev) => new Set(prev).add(job.jobId))
    setRetryError(null)
    setRetryStatus(null)

    try {
      const endpoint = `/api/parse-jobs/${req.jobId}/retry`
      let res = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      })

      // 兼容 B1-12 现有零字节 POST 路由（如遇 400 invalid_input 自动回退一次无正文同源 POST）
      if (res.status === 400) {
        const errPayload = (await res.json().catch(() => null)) as { code?: string } | null
        if (errPayload?.code === 'invalid_input') {
          res = await fetch(endpoint, {
            method: 'POST',
            mode: 'same-origin',
            cache: 'no-store',
          })
        }
      }

      if (res.status === 403) {
        setRetryError(c.retryForbidden)
        return
      }
      if (!res.ok) {
        setRetryError(c.retryError)
        return
      }

      const data = (await res.json().catch(() => null)) as { job?: { attempt?: number } } | null
      const nextAttempt = typeof data?.job?.attempt === 'number' ? data.job.attempt : job.attempt + 1
      setFiles((prev) => prev.map((item) => (item.jobId === job.jobId ? { ...item, attempt: nextAttempt } : item)))
      setRetryStatus(`${c.retryQueuedPrefix}${req.failedPages.join(', ')}${c.retryQueuedSuffix}`)
    } catch {
      setRetryError(c.retryError)
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev)
        next.delete(job.jobId)
        return next
      })
    }
  }

  function handleDecisionChange(candidateId: string, decision: EvidenceDecision) {
    setCandidates((prev) => prev.map((item) => (item.id === candidateId ? { ...item, decision } : item)))
  }

  const summary = summarizeParseFiles(files)
  const allowContinue = canContinueFromStage(stage, budgetStopReached)

  return (
    <section
      aria-labelledby={headingId}
      data-parse-progress-panel=""
      data-parse-stage={stage}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id={headingId} className="type-h3 text-ink">
            {c.heading}
          </h3>
          <p className="text-xs leading-relaxed text-ink-muted">{c.subtitle}</p>
        </div>
        {pollingState !== 'idle' ? (
          <span
            data-parse-polling-state={pollingState}
            className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-1 ${
              pollingState === 'active' ? 'bg-info-soft text-info' : 'bg-surface-muted text-ink-muted'
            }`}
          >
            {pollingState === 'active' ? c.pollingActive : c.pollingPaused}
          </span>
        ) : null}
      </div>

      {budgetStopReached ? (
        <div
          role="alert"
          data-parse-budget-stop=""
          className="space-y-2.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4 text-sm text-warn"
        >
          <p className="font-semibold">{c.w6Title}</p>
          <p className="text-xs leading-relaxed text-ink">{c.w6Body}</p>
          <Button asChild variant="outline" size="sm" className="min-h-11">
            <Link href="/wallet">{c.w6WalletCta}</Link>
          </Button>
        </div>
      ) : null}

      {retryError ? (
        <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
          {retryError}
        </p>
      ) : null}

      {retryStatus ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs text-ok">
          {retryStatus}
        </p>
      ) : null}

      {files.length === 0 ? (
        <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="text-sm font-medium text-ink">{c.emptyTitle}</p>
          <p className="text-xs leading-relaxed text-ink-muted">{c.emptyBody}</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <p className="type-caption text-ink-muted">{c.summaryParsed}</p>
                <p className="mt-0.5 text-base font-semibold tabular-nums text-ok">{summary.parsedCount}</p>
              </div>
              <div>
                <p className="type-caption text-ink-muted">{c.summaryFailed}</p>
                <p className="mt-0.5 text-base font-semibold tabular-nums text-danger">{summary.failedCount}</p>
              </div>
              <div>
                <p className="type-caption text-ink-muted">{c.summaryManual}</p>
                <p className="mt-0.5 text-base font-semibold tabular-nums text-warn">{summary.manualCount}</p>
              </div>
              <div>
                <p className="type-caption text-ink-muted">{c.summaryTotal}</p>
                <p className="mt-0.5 text-base font-semibold tabular-nums text-ink">{summary.totalPages}</p>
              </div>
            </div>
            <progress
              aria-label={c.progressLabel}
              value={summary.parsedCount}
              max={Math.max(1, summary.totalPages)}
              className="h-2 w-full overflow-hidden rounded-full accent-brand"
            />
          </div>

          <ul className="space-y-3">
            {files.map((file) => {
              const failedPages = selectFailedPagesForRetry(file)
              const retrying = retryingIds.has(file.jobId)
              return (
                <li key={file.jobId} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">{file.fileName}</p>
                      <p className="type-caption text-ink-muted">
                        {lang === 'en' ? `${c.attemptPrefix} #${file.attempt}` : `${c.attemptPrefix} ${file.attempt} ${c.attemptSuffix}`}
                      </p>
                    </div>
                    {failedPages.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        data-parse-action="retry-failed"
                        data-parse-job-id={file.jobId}
                        disabled={retrying}
                        onClick={() => void handleRetryFailedPages(file)}
                      >
                        {retrying ? c.retryingBtn : `${c.retryFailedBtn} (${failedPages.length})`}
                      </Button>
                    ) : null}
                  </div>

                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {file.pages.map((page) => (
                      <li
                        key={`${file.jobId}-${page.pageNumber}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-ink">
                          {lang === 'en' ? `${c.pagePrefix} ${page.pageNumber}` : `${c.pagePrefix} ${page.pageNumber} ${c.pageSuffix}`}
                        </span>
                        <span
                          className={`rounded-[var(--radius-pill)] px-2 py-0.5 font-medium ${
                            page.status === 'PARSED' ? 'bg-ok-soft text-ok' : page.status === 'FAILED' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn'
                          }`}
                        >
                          {c.pageStatuses[page.status]}
                        </span>
                        {page.errorSummary ? <span className="w-full text-ink-muted [overflow-wrap:anywhere]">{page.errorSummary}</span> : null}
                      </li>
                    ))}
                  </ul>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {candidates.length > 0 ? (
        <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="text-sm font-semibold text-ink">{c.evidenceHeading}</p>
          <ul className="space-y-3">
            {candidates.map((cand) => (
              <li key={cand.id} className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink">{cand.label}</p>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{cand.excerpt}</p>
                  <p className="type-caption text-ink-subtle">
                    {c.evidenceSourcePrefix}
                    {cand.sourceFile} · {lang === 'en' ? `${c.pagePrefix} ${cand.pageNumber}` : `${c.pagePrefix} ${cand.pageNumber} ${c.pageSuffix}`}
                  </p>
                </div>
                <fieldset className="flex flex-wrap gap-2">
                  <legend className="sr-only">{cand.label}</legend>
                  {(['confirm', 'skip', 'insufficient_evidence'] as const).map((decision) => (
                    <Button
                      key={decision}
                      type="button"
                      size="sm"
                      variant={cand.decision === decision ? 'default' : 'outline'}
                      className="min-h-11"
                      data-evidence-decision={decision}
                      aria-pressed={cand.decision === decision}
                      onClick={() => handleDecisionChange(cand.id, decision)}
                    >
                      {c.decisions[decision]}
                    </Button>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {stage === 'W7_DRAFT_READY' && !draftPublished ? (
        <div className="space-y-2 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4 text-xs text-info">
          <p className="font-semibold">{c.w7Title}</p>
          <p className="leading-relaxed text-ink">{c.w7Body}</p>
          <Button asChild variant="outline" size="sm" className="min-h-11">
            <Link href="/editor">{c.w7EditorCta}</Link>
          </Button>
        </div>
      ) : null}

      {allowContinue ? (
        <div>
          <Button type="button" data-parse-action="continue" className="min-h-11">
            {c.continueBtn}
          </Button>
        </div>
      ) : null}

      <p className="type-caption text-ink-muted">{c.w8Notice}</p>
    </section>
  )
}

export function ParseProgressDisclosure({ locale }: { readonly locale: string }) {
  const lang: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const c = COPY[lang]
  const [open, setOpen] = useState(false)

  return (
    <details
      data-parse-progress-disclosure=""
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
    >
      <summary className="ui-interactive flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm font-medium text-ink">
        <span>{c.disclosureTitle}</span>
        <span className="type-caption text-ink-muted">{c.disclosureHint}</span>
      </summary>
      {open ? (
        <div className="border-t border-line p-4">
          <ParseProgress locale={lang} />
        </div>
      ) : null}
    </details>
  )
}
