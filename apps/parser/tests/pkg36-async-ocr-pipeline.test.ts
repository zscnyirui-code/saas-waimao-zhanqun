import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createAsyncOcrParsePipeline } from '../src/index.ts'

async function expectAppErrorAsync(fn: () => Promise<unknown>): Promise<AppError> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  return caught as AppError
}

describe('PKG-36 异步资料解析状态机与扫描件 OCR 单页容错管线（B1-07 & B1-12 J2-03 验收）', () => {
  it('B1-12 enqueueParseJob 入队后初始状态为 QUEUED，且可按租户查询任务快照', () => {
    const pipeline = createAsyncOcrParsePipeline()

    const queued = pipeline.enqueueParseJob({
      tenantId: 'tenant-parse-01',
      fileId: 'file-brochure-001',
      pages: [
        { pageNumber: 1, kind: 'TEXT_LAYER', rawTextOrImageRef: 'Company Profile: Industrial Valve Manufacturer' },
        { pageNumber: 2, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 's3://tenant-parse-01/cert-iso9001.png' },
      ],
    })

    expect(queued.status).toBe('QUEUED')
    expect(queued.tenantId).toBe('tenant-parse-01')
    expect(queued.fileId).toBe('file-brochure-001')
    expect(queued.totalPages).toBe(2)
    expect(queued.succeededPages).toEqual([])
    expect(queued.skippedFailedPages).toEqual([])

    const fetched = pipeline.getParseJob('tenant-parse-01', queued.jobId)
    expect(fetched).toEqual(queued)
  })

  it('B1-07 & B1-12 混合原生文本页与扫描图片页全部成功抽取时，状态流转为 COMPLETED', async () => {
    const pipeline = createAsyncOcrParsePipeline()
    const ocrCalls: Array<{ imageRef: string; pageNumber: number }> = []

    const queued = pipeline.enqueueParseJob({
      tenantId: 'tenant-parse-02',
      fileId: 'file-catalog-2026',
      pages: [
        { pageNumber: 1, kind: 'TEXT_LAYER', rawTextOrImageRef: 'Model: LV-500 Stainless Ball Valve' },
        { pageNumber: 2, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 's3://tenant-parse-02/poster-spec-p2.jpg' },
        { pageNumber: 3, kind: 'TEXT_LAYER', rawTextOrImageRef: 'Working Pressure: PN16 / PN40' },
      ],
    })

    const completed = await pipeline.runQueuedParseJob(queued.jobId, {
      async ocrExtractor(imageRef, pageNumber) {
        ocrCalls.push({ imageRef, pageNumber })
        return 'OCR Extracted: CE 0036 Pressure Equipment Directive Certified'
      },
    })

    expect(ocrCalls).toEqual([{ imageRef: 's3://tenant-parse-02/poster-spec-p2.jpg', pageNumber: 2 }])
    expect(completed.status).toBe('COMPLETED')
    expect(completed.totalPages).toBe(3)
    expect(completed.skippedFailedPages).toEqual([])
    expect(completed.succeededPages).toEqual([
      {
        pageNumber: 1,
        extractedText: 'Model: LV-500 Stainless Ball Valve',
        sourceMethod: 'NATIVE_TEXT',
      },
      {
        pageNumber: 2,
        extractedText: 'OCR Extracted: CE 0036 Pressure Equipment Directive Certified',
        sourceMethod: 'OCR',
      },
      {
        pageNumber: 3,
        extractedText: 'Working Pressure: PN16 / PN40',
        sourceMethod: 'NATIVE_TEXT',
      },
    ])
  })

  it('B1-12 第 2 页损坏导致 OCR 抛错而第 1、3 页正常时，绝不中断整份文档，记录跳过页并置 PARTIAL_COMPLETED', async () => {
    const pipeline = createAsyncOcrParsePipeline()

    const queued = pipeline.enqueueParseJob({
      tenantId: 'tenant-parse-03',
      fileId: 'file-mixed-scan',
      pages: [
        { pageNumber: 1, kind: 'TEXT_LAYER', rawTextOrImageRef: 'Page 1 Cover: Precision CNC Machining' },
        { pageNumber: 2, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 's3://tenant-parse-03/corrupted-page-2.tiff' },
        { pageNumber: 3, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 's3://tenant-parse-03/valid-page-3.png' },
      ],
    })

    const partial = await pipeline.runQueuedParseJob(queued.jobId, {
      async ocrExtractor(imageRef, pageNumber) {
        if (pageNumber === 2) {
          throw new Error(`corrupted_image_stream:${imageRef}`)
        }
        return 'Page 3 OCR: Tolerance +/- 0.005mm'
      },
    })

    expect(partial.status).toBe('PARTIAL_COMPLETED')
    expect(partial.succeededPages).toEqual([
      {
        pageNumber: 1,
        extractedText: 'Page 1 Cover: Precision CNC Machining',
        sourceMethod: 'NATIVE_TEXT',
      },
      {
        pageNumber: 3,
        extractedText: 'Page 3 OCR: Tolerance +/- 0.005mm',
        sourceMethod: 'OCR',
      },
    ])
    expect(partial.skippedFailedPages).toHaveLength(1)
    expect(partial.skippedFailedPages[0]?.pageNumber).toBe(2)
    expect(partial.skippedFailedPages[0]?.errorReason).toContain('corrupted_image_stream')

    const stored = pipeline.getParseJob('tenant-parse-03', queued.jobId)
    expect(stored?.status).toBe('PARTIAL_COMPLETED')
  })

  it('B1-12 所有页面均解析失败时，任务状态置为 FAILED 且保留全部失败原因', async () => {
    const pipeline = createAsyncOcrParsePipeline()

    const queued = pipeline.enqueueParseJob({
      tenantId: 'tenant-parse-04',
      fileId: 'file-all-broken',
      pages: [
        { pageNumber: 1, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 's3://tenant-parse-04/bad-1.png' },
        { pageNumber: 2, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 's3://tenant-parse-04/bad-2.png' },
      ],
    })

    const failed = await pipeline.runQueuedParseJob(queued.jobId, {
      async ocrExtractor(_imageRef, pageNumber) {
        throw new Error(`ocr_timeout_on_page_${pageNumber}`)
      },
    })

    expect(failed.status).toBe('FAILED')
    expect(failed.succeededPages).toEqual([])
    expect(failed.skippedFailedPages).toHaveLength(2)
    expect(failed.skippedFailedPages.map((p) => p.pageNumber)).toEqual([1, 2])
  })

  it('B1-12 getParseJob 严格执行跨租户隔离，其他租户无法读取任务快照', async () => {
    const pipeline = createAsyncOcrParsePipeline()

    const queued = pipeline.enqueueParseJob({
      tenantId: 'tenant-alpha',
      fileId: 'file-secret-spec',
      pages: [{ pageNumber: 1, kind: 'TEXT_LAYER', rawTextOrImageRef: 'Confidential OEM Spec' }],
    })
    await pipeline.runQueuedParseJob(queued.jobId)

    expect(pipeline.getParseJob('tenant-alpha', queued.jobId)?.status).toBe('COMPLETED')
    expect(pipeline.getParseJob('tenant-bravo', queued.jobId)).toBeNull()
  })

  it('B1-12 对不存在的 jobId 调用 runQueuedParseJob 抛 AppError', async () => {
    const pipeline = createAsyncOcrParsePipeline()
    await expectAppErrorAsync(() => pipeline.runQueuedParseJob('missing-job-999'))
  })
})
