// UI-DX-11 / ADM-PARSE-JOB-PROGRESS-UI：资料抽取进度（W1–W8）、仅重试失败页筛选与页面可见性轮询控制纯逻辑（无 'use client'）。

export type ParsePageStatus = 'PARSED' | 'FAILED' | 'NEEDS_MANUAL'

export type ParseJobStage =
  | 'W1_IDLE'
  | 'W2_PARSING'
  | 'W3_EVIDENCE'
  | 'W4_PARTIAL_FAILED'
  | 'W5_GENERATING'
  | 'W6_BUDGET_STOP'
  | 'W7_DRAFT_READY'
  | 'W8_ARCHIVED'

export type EvidenceDecision = 'confirm' | 'skip' | 'insufficient_evidence'

export interface ParsePageRecord {
  readonly pageNumber: number
  readonly status: ParsePageStatus
  readonly errorSummary?: string | null
}

export interface ParseFileJobRecord {
  readonly jobId: string
  readonly fileName: string
  readonly attempt: number
  readonly pages: readonly ParsePageRecord[]
}

export interface EvidenceCandidateItem {
  readonly id: string
  readonly label: string
  readonly excerpt: string
  readonly sourceFile: string
  readonly pageNumber: number
  readonly decision: EvidenceDecision
}

export interface ParseProgressSnapshot {
  readonly stage: ParseJobStage
  readonly files: readonly ParseFileJobRecord[]
  readonly candidates: readonly EvidenceCandidateItem[]
  readonly budgetStopReached: boolean
  readonly draftPublished: boolean
}

export interface ParseSummaryCounts {
  readonly totalPages: number
  readonly parsedCount: number
  readonly failedCount: number
  readonly manualCount: number
}

export interface FailedPagesRetryPayload {
  readonly jobId: string
  readonly failedPages: readonly number[]
}

export function summarizeParseFiles(files: readonly ParseFileJobRecord[]): ParseSummaryCounts {
  let totalPages = 0
  let parsedCount = 0
  let failedCount = 0
  let manualCount = 0
  for (const file of files) {
    for (const page of file.pages) {
      totalPages += 1
      if (page.status === 'PARSED') parsedCount += 1
      else if (page.status === 'FAILED') failedCount += 1
      else manualCount += 1
    }
  }
  return { totalPages, parsedCount, failedCount, manualCount }
}

export function selectFailedPagesForRetry(job: ParseFileJobRecord): readonly number[] {
  return job.pages
    .filter((page) => page.status === 'FAILED')
    .map((page) => page.pageNumber)
    .sort((a, b) => a - b)
}

export function buildFailedPagesRetryRequest(job: ParseFileJobRecord): FailedPagesRetryPayload | null {
  const jobId = job.jobId.trim()
  if (!jobId) return null
  const failedPages = selectFailedPagesForRetry(job)
  if (failedPages.length === 0) return null
  return { jobId, failedPages }
}

export function canContinueFromStage(stage: ParseJobStage, budgetStopReached: boolean): boolean {
  if (budgetStopReached || stage === 'W6_BUDGET_STOP') return false
  return stage === 'W3_EVIDENCE' || stage === 'W5_GENERATING' || stage === 'W7_DRAFT_READY'
}

export function shouldPollProgress(visibilityState: DocumentVisibilityState, stage: ParseJobStage, activeJobCount: number): boolean {
  if (visibilityState === 'hidden') return false
  if (activeJobCount <= 0) return false
  return stage === 'W2_PARSING' || stage === 'W5_GENERATING'
}
