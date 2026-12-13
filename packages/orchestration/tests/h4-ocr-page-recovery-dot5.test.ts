// B1-07/12, H4-02/05/06. A local extractor supplies the two scanned pages.
// The caller explicitly indexes successful pages and saves references; no OCR or AI service.
import { type AsyncParseJobSnapshot, createAsyncOcrParsePipeline } from '@platform/parser'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the original page after a skipped scan, then retrieves all three exactly once when the merchant retries the same catalog', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  const network = vi.fn(() => {
    throw new Error('No external requests')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime()
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke').mockRejectedValue(new Error('Local search only'))
  const { knowledgeRetrieval: kb } = runtime
  const pipeline = createAsyncOcrParsePipeline()
  const tenantId = 'harbor-shop'
  const fileId = 'harbor-product-portfolio'
  const fileName = 'Harbor collections.pdf'
  const retail = 'HarborLight collection: retail window lighting and display shelves.'
  const gallery = 'HarborLight collection: adjustable wallwashers for gallery exhibits.'
  const atrium = 'HarborLight collection: pendant luminaires for atrium seating.'
  const { jobId } = pipeline.enqueueParseJob({
    tenantId,
    fileId,
    pages: [
      { pageNumber: 1, kind: 'TEXT_LAYER', rawTextOrImageRef: retail },
      { pageNumber: 2, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 'sheet-gallery' },
      { pageNumber: 3, kind: 'SCANNED_IMAGE', rawTextOrImageRef: 'sheet-atrium' },
    ],
  })
  function read() {
    const snapshot = pipeline.getParseJob(tenantId, jobId)
    if (!snapshot) throw new Error('Missing catalog job')
    expect(snapshot).toMatchObject({ jobId, fileId, tenantId, totalPages: 3 })
    return snapshot
  }
  expect(read().status).toBe('QUEUED')
  let attempts = 0
  const extract = vi.fn(async (image: string, pageNumber: number) => {
    if (image === 'sheet-gallery' && pageNumber === 2) {
      attempts++
      if (attempts === 1) throw new Error('scan unavailable')
      return gallery
    }
    if (image === 'sheet-atrium' && pageNumber === 3) return atrium
    throw new Error('Unexpected scan')
  })
  async function parse() {
    const run = pipeline.runQueuedParseJob(jobId, { ocrExtractor: extract })
    expect(read().status).toBe('PROCESSING')
    const finished = await run
    const snapshot = read()
    expect(snapshot).toEqual(finished)
    return snapshot
  }

  const search = (query: string, topK = 10) => kb.search({ tenantId, mode: 'MERCHANT_INTERNAL', query, topK })
  async function indexAndCheck(snapshot: AsyncParseJobSnapshot, expected: { pageNumber: number; text: string }[], generationId: string) {
    const chunks = kb.ingestDocument({
      tenantId,
      docId: snapshot.fileId,
      fileName,
      visibility: 'INTERNAL',
      pages: snapshot.succeededPages.map(({ pageNumber, extractedText }) => ({ pageNumber, text: extractedText })),
    })
    expect(chunks).toHaveLength(expected.length)
    // Use a limit above the full catalog size: leftover entries must not be hidden by top-K.
    const result = await search('HarborLight collection')
    expect(result.routeUsed).toBe('HYBRID_RAG')
    const pages = [...result.chunks].sort((a, b) => a.pageNumber - b.pageNumber)
    expect(pages.map(({ docId, fileName, pageNumber, text }) => ({ docId, fileName, pageNumber, text }))).toEqual(
      expected.map((page) => ({ docId: fileId, fileName, ...page })),
    )
    const cited = result.chunks.map((chunk) => chunk.chunkId)
    expect(result.citedChunkIds).toEqual(cited)
    expect(new Set(cited).size).toBe(expected.length)
    expect([...cited].sort()).toEqual(chunks.map((chunk) => chunk.chunkId).sort())
    kb.recordGenerationCitations({ tenantId, generationId, chunkIds: result.citedChunkIds })
    expect(kb.getGenerationCitations(tenantId, generationId)).toEqual(cited)
    const third = await search('pendant luminaires for atrium seating', 1)
    expect(third.chunks).toEqual([expect.objectContaining({ docId: fileId, fileName, pageNumber: 3, text: atrium })])
    expect(third.citedChunkIds).toEqual([pages.find((p) => p.pageNumber === 3)?.chunkId])
    return cited
  }

  const first = { pageNumber: 1, extractedText: retail, sourceMethod: 'NATIVE_TEXT' }
  const second = { pageNumber: 2, extractedText: gallery, sourceMethod: 'OCR' }
  const third = { pageNumber: 3, extractedText: atrium, sourceMethod: 'OCR' }
  const partial = await parse()
  expect(partial.status).toBe('PARTIAL_COMPLETED')
  expect(partial.succeededPages).toEqual([first, third])
  expect(partial.skippedFailedPages).toEqual([{ pageNumber: 2, errorReason: 'scan unavailable' }])
  const before = await indexAndCheck(
    partial,
    [
      { pageNumber: 1, text: retail },
      { pageNumber: 3, text: atrium },
    ],
    'before-retry',
  )
  const galleryQuery = 'adjustable wallwashers for gallery exhibits'
  // A fuzzy match on a different page is not evidence that the missing page was read.
  expect((await search(galleryQuery)).chunks.some((c) => c.pageNumber === 2 || c.text === gallery)).toBe(false)
  const restored = await parse()
  expect(restored.status).toBe('COMPLETED')
  expect(restored.succeededPages).toEqual([first, second, third])
  expect(restored.skippedFailedPages).toEqual([])
  expect(extract.mock.calls).toEqual([
    ['sheet-gallery', 2],
    ['sheet-atrium', 3],
    ['sheet-gallery', 2],
    ['sheet-atrium', 3],
  ])
  const after = await indexAndCheck(
    restored,
    [
      { pageNumber: 1, text: retail },
      { pageNumber: 2, text: gallery },
      { pageNumber: 3, text: atrium },
    ],
    'after-retry',
  )
  const hit = await search(galleryQuery, 1)
  expect(hit.chunks).toEqual([expect.objectContaining({ docId: fileId, fileName, pageNumber: 2, text: gallery })])
  expect(hit.citedChunkIds).toEqual([hit.chunks[0]?.chunkId])
  expect(after).toContain(hit.chunks[0]?.chunkId)
  expect(kb.getGenerationCitations(tenantId, 'before-retry')).toEqual(before)
  expect(partial.succeededPages).toEqual([first, third])
  expect(invoke).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
