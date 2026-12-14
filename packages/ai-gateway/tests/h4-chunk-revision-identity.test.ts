// Independent H4-CHUNK-REVISION-IDENTITY acceptance test.
// Verifies in-place same-page same-paragraph revision distinguishes old vs new chunkId,
// stale chunkIds cannot bind to revised text, page moves and deletions behave cleanly, and sibling tenants stay isolated.
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createKnowledgeRetrievalEngine } from '../src/retrieval.ts'

describe('H4-CHUNK-REVISION-IDENTITY: distinguish chunk citations across in-place revisions, page moves, and deletions', () => {
  it('in-place same-page same-paragraph revision returns only new text, distinguishes old vs new generation citations, and rejects stale chunkId', async () => {
    const engine = createKnowledgeRetrievalEngine()
    const tenantAlpha = 'tenant-h4-rev-alpha'
    const tenantBeta = 'tenant-h4-rev-beta'

    // Seed sibling tenant with identical docId/page/paragraph slot to verify full isolation.
    const betaChunks = engine.ingestDocument({
      tenantId: tenantBeta,
      docId: 'catalog-main',
      fileName: 'beta-spec.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Beta aluminum luminaire IP66 outdoor warranty 5 years.' }],
    })
    expect(betaChunks).toHaveLength(1)
    const betaChunkId = betaChunks[0]?.chunkId
    expect(betaChunkId).toBeTruthy()
    engine.recordGenerationCitations({
      tenantId: tenantBeta,
      generationId: 'gen-beta-1',
      chunkIds: [betaChunkId ?? ''],
    })

    // V1 ingest for Alpha on page 1, paragraph 0.
    const v1Chunks = engine.ingestDocument({
      tenantId: tenantAlpha,
      docId: 'catalog-main',
      fileName: 'alpha-spec.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Model HX-100 steel valve pressure rating 12 bar legacy edition.' }],
    })
    expect(v1Chunks).toHaveLength(1)
    const v1Search = await engine.search({
      tenantId: tenantAlpha,
      mode: 'BUYER_PUBLIC',
      query: 'HX-100 steel valve pressure',
    })
    expect(v1Search.chunks).toHaveLength(1)
    const oldChunkId = v1Search.citedChunkIds[0]
    expect(oldChunkId).toBe(v1Chunks[0]?.chunkId)
    engine.recordGenerationCitations({
      tenantId: tenantAlpha,
      generationId: 'gen-alpha-v1',
      chunkIds: v1Search.citedChunkIds,
    })

    // V2 in-place revision on exact same docId, page 1, paragraph 0.
    const v2Chunks = engine.ingestDocument({
      tenantId: tenantAlpha,
      docId: 'catalog-main',
      fileName: 'alpha-spec.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Model HX-100 steel valve pressure rating 25 bar upgraded edition.' }],
    })
    expect(v2Chunks).toHaveLength(1)
    const newChunkId = v2Chunks[0]?.chunkId
    expect(newChunkId).toBeTruthy()
    expect(newChunkId).not.toBe(oldChunkId)

    // Search returns ONLY new text and new chunkId; old text is gone.
    const v2Search = await engine.search({
      tenantId: tenantAlpha,
      mode: 'BUYER_PUBLIC',
      query: 'HX-100 steel valve pressure',
    })
    expect(v2Search.chunks).toHaveLength(1)
    expect(v2Search.chunks[0]?.text).toContain('25 bar upgraded edition')
    expect(v2Search.chunks[0]?.text).not.toContain('12 bar legacy edition')
    expect(v2Search.citedChunkIds).toStrictEqual([newChunkId])

    const legacySearch = await engine.search({
      tenantId: tenantAlpha,
      mode: 'BUYER_PUBLIC',
      query: '12 bar legacy',
    })
    expect(legacySearch.chunks.every((c) => !c.text.includes('12 bar legacy'))).toBe(true)

    // Recording new generation citations and reading back both distinguishes old vs new references.
    engine.recordGenerationCitations({
      tenantId: tenantAlpha,
      generationId: 'gen-alpha-v2',
      chunkIds: v2Search.citedChunkIds,
    })
    expect(engine.getGenerationCitations(tenantAlpha, 'gen-alpha-v1')).toStrictEqual([oldChunkId])
    expect(engine.getGenerationCitations(tenantAlpha, 'gen-alpha-v2')).toStrictEqual([newChunkId])
    expect(engine.getGenerationCitations(tenantAlpha, 'gen-alpha-v1')).not.toStrictEqual(engine.getGenerationCitations(tenantAlpha, 'gen-alpha-v2'))

    // Stale oldChunkId is invalidated and must never resolve against the revised chunk.
    expect(() =>
      engine.recordGenerationCitations({
        tenantId: tenantAlpha,
        generationId: 'gen-alpha-stale-attempt',
        chunkIds: [oldChunkId ?? ''],
      }),
    ).toThrow(AppError)

    // Sibling tenant Beta search and citations remain completely unaffected.
    const betaSearch = await engine.search({
      tenantId: tenantBeta,
      mode: 'BUYER_PUBLIC',
      query: 'IP66 outdoor warranty',
    })
    expect(betaSearch.chunks).toHaveLength(1)
    expect(betaSearch.citedChunkIds).toStrictEqual([betaChunkId])
    expect(engine.getGenerationCitations(tenantBeta, 'gen-beta-1')).toStrictEqual([betaChunkId])
  })

  it('page move and document deletion + re-ingest allocate fresh chunkIds without reviving old citations', async () => {
    const engine = createKnowledgeRetrievalEngine()
    const tenantId = 'tenant-h4-rev-lifecycle'

    const initial = engine.ingestDocument({
      tenantId,
      docId: 'manual-01',
      fileName: 'manual.pdf',
      visibility: 'MERCHANT_INTERNAL',
      pages: [{ pageNumber: 2, text: 'Thermal cutoff switch calibration procedure.' }],
    })
    const page2Id = initial[0]?.chunkId ?? ''
    engine.recordGenerationCitations({ tenantId, generationId: 'gen-p2', chunkIds: [page2Id] })

    // Move same content to page 4.
    const moved = engine.ingestDocument({
      tenantId,
      docId: 'manual-01',
      fileName: 'manual.pdf',
      visibility: 'MERCHANT_INTERNAL',
      pages: [{ pageNumber: 4, text: 'Thermal cutoff switch calibration procedure.' }],
    })
    const page4Id = moved[0]?.chunkId ?? ''
    expect(page4Id).not.toBe(page2Id)
    expect(moved[0]?.pageNumber).toBe(4)

    const movedSearch = await engine.search({ tenantId, mode: 'MERCHANT_INTERNAL', query: 'thermal cutoff calibration' })
    expect(movedSearch.chunks).toHaveLength(1)
    expect(movedSearch.chunks[0]?.pageNumber).toBe(4)
    expect(movedSearch.citedChunkIds).toStrictEqual([page4Id])
    expect(() => engine.recordGenerationCitations({ tenantId, generationId: 'gen-stale-p2', chunkIds: [page2Id] })).toThrow(AppError)

    // Delete document: search yields 0 chunks and page4Id is invalidated.
    expect(engine.deleteDocument(tenantId, 'manual-01')).toBe(1)
    const afterDelete = await engine.search({ tenantId, mode: 'MERCHANT_INTERNAL', query: 'thermal cutoff calibration' })
    expect(afterDelete.chunks).toStrictEqual([])
    expect(() => engine.recordGenerationCitations({ tenantId, generationId: 'gen-stale-p4', chunkIds: [page4Id] })).toThrow(AppError)

    // Re-ingest on original page 2 after deletion: must still get a brand-new revision chunkId.
    const recreated = engine.ingestDocument({
      tenantId,
      docId: 'manual-01',
      fileName: 'manual.pdf',
      visibility: 'MERCHANT_INTERNAL',
      pages: [{ pageNumber: 2, text: 'Thermal cutoff switch calibration procedure v3.' }],
    })
    const recreatedId = recreated[0]?.chunkId ?? ''
    expect(recreatedId).not.toBe(page2Id)
    expect(recreatedId).not.toBe(page4Id)
    expect(() => engine.recordGenerationCitations({ tenantId, generationId: 'gen-stale-p2-again', chunkIds: [page2Id] })).toThrow(AppError)
  })
})
