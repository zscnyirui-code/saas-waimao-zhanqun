// PKG-36（B1-07 扫描件/海报图片 OCR 可插拔抽取 + B1-12 排队中->解析中->部分完成/已完成/失败异步状态机与单页故障跳过继续）。

import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'

export type AsyncParseJobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'PARTIAL_COMPLETED' | 'FAILED'

export interface OcrPageInput {
  readonly pageNumber: number
  readonly kind: 'TEXT_LAYER' | 'SCANNED_IMAGE'
  readonly rawTextOrImageRef: string
}

export interface AsyncParseJobSnapshot {
  readonly jobId: string
  readonly tenantId: string
  readonly fileId: string
  readonly status: AsyncParseJobStatus
  readonly totalPages: number
  readonly succeededPages: readonly { readonly pageNumber: number; readonly extractedText: string; readonly sourceMethod: 'NATIVE_TEXT' | 'OCR' }[]
  readonly skippedFailedPages: readonly { readonly pageNumber: number; readonly errorReason: string }[]
}

export interface AsyncOcrParsePipeline {
  enqueueParseJob(input: { readonly tenantId: string; readonly fileId: string; readonly pages: readonly OcrPageInput[] }): AsyncParseJobSnapshot
  runQueuedParseJob(
    jobId: string,
    opts?: {
      readonly ocrExtractor?: (imageRef: string, pageNumber: number) => Promise<string>
    },
  ): Promise<AsyncParseJobSnapshot>
  getParseJob(tenantId: string, jobId: string): AsyncParseJobSnapshot | null
}

interface InternalParseJobRecord {
  readonly jobId: string
  readonly tenantId: string
  readonly fileId: string
  readonly pages: readonly OcrPageInput[]
  status: AsyncParseJobStatus
  succeededPages: Array<{ readonly pageNumber: number; readonly extractedText: string; readonly sourceMethod: 'NATIVE_TEXT' | 'OCR' }>
  skippedFailedPages: Array<{ readonly pageNumber: number; readonly errorReason: string }>
}

function toJobSnapshot(record: InternalParseJobRecord): AsyncParseJobSnapshot {
  return {
    jobId: record.jobId,
    tenantId: record.tenantId,
    fileId: record.fileId,
    status: record.status,
    totalPages: record.pages.length,
    succeededPages: record.succeededPages.map((p) => ({ ...p })),
    skippedFailedPages: record.skippedFailedPages.map((p) => ({ ...p })),
  }
}

export function createAsyncOcrParsePipeline(): AsyncOcrParsePipeline {
  const jobsById = new Map<string, InternalParseJobRecord>()

  return {
    enqueueParseJob(input) {
      const tenantId = input.tenantId.trim()
      const fileId = input.fileId.trim()
      if (tenantId.length === 0 || fileId.length === 0) {
        throw new AppError('invalid_input', 'tenantId and fileId must not be empty')
      }

      const jobId = randomUUID()
      const record: InternalParseJobRecord = {
        jobId,
        tenantId,
        fileId,
        pages: input.pages.map((p) => ({ ...p })),
        status: 'QUEUED',
        succeededPages: [],
        skippedFailedPages: [],
      }
      jobsById.set(jobId, record)
      return toJobSnapshot(record)
    },

    async runQueuedParseJob(jobId, opts) {
      const record = jobsById.get(jobId)
      if (!record) {
        throw new AppError('not_found', `async parse job not found: ${jobId}`)
      }

      record.status = 'PROCESSING'
      const succeeded: InternalParseJobRecord['succeededPages'] = []
      const skipped: InternalParseJobRecord['skippedFailedPages'] = []

      for (const page of record.pages) {
        try {
          if (page.kind === 'TEXT_LAYER') {
            succeeded.push({
              pageNumber: page.pageNumber,
              extractedText: page.rawTextOrImageRef,
              sourceMethod: 'NATIVE_TEXT',
            })
          } else {
            if (!opts?.ocrExtractor) {
              throw new Error(`ocr_extractor_missing_for_page_${page.pageNumber}`)
            }
            const extractedText = await opts.ocrExtractor(page.rawTextOrImageRef, page.pageNumber)
            succeeded.push({
              pageNumber: page.pageNumber,
              extractedText,
              sourceMethod: 'OCR',
            })
          }
        } catch (err) {
          const errorReason = err instanceof Error ? err.message : String(err)
          skipped.push({
            pageNumber: page.pageNumber,
            errorReason,
          })
        }
      }

      record.succeededPages = succeeded
      record.skippedFailedPages = skipped

      if (skipped.length === 0) {
        record.status = 'COMPLETED'
      } else if (succeeded.length > 0) {
        record.status = 'PARTIAL_COMPLETED'
      } else {
        record.status = 'FAILED'
      }

      return toJobSnapshot(record)
    },

    getParseJob(tenantId, jobId) {
      const tid = tenantId.trim()
      if (tid.length === 0) return null
      const record = jobsById.get(jobId)
      if (!record || record.tenantId !== tid) {
        return null
      }
      return toJobSnapshot(record)
    },
  }
}
