import type { FactReader, FactRecord, FactSubjectType } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { PlatformKnowledgeEntry, SourceDocumentInput } from '../src/index.ts'
import { createKnowledgeRetrievalEngine } from '../src/index.ts'

function expectAppError(fn: () => unknown, expectedCode: AppError['code']): AppError {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).toBe(expectedCode)
    return appErr
  }
  throw new Error(`Expected AppError(${expectedCode}) to be thrown, but nothing was thrown`)
}

async function expectAppErrorAsync(promise: Promise<unknown>, expectedCode: AppError['code']): Promise<AppError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).toBe(expectedCode)
    return appErr
  }
  throw new Error(`Expected AppError(${expectedCode}) to reject, but resolved`)
}

function makeFakeFactReader(recordsBySubject: Map<string, FactRecord[]>): {
  reader: FactReader
  calls: { subjectType: FactSubjectType; subjectId: string | null }[]
} {
  const calls: { subjectType: FactSubjectType; subjectId: string | null }[] = []
  const reader: FactReader = {
    async getMany(ids) {
      const result = new Map<string, FactRecord>()
      const wanted = new Set(ids)
      for (const list of recordsBySubject.values()) {
        for (const item of list) {
          if (wanted.has(item.id)) result.set(item.id, item)
        }
      }
      return result
    },
    async confirmedFor(subjectType, subjectId) {
      calls.push({ subjectType, subjectId })
      return recordsBySubject.get(`${subjectType}:${subjectId ?? 'null'}`) ?? []
    },
  }
  return { reader, calls }
}

function makeDoc(overrides: Partial<SourceDocumentInput> = {}): SourceDocumentInput {
  return {
    docId: 'doc-1',
    tenantId: 'tenant-alpha',
    fileName: 'led-highbay-datasheet.pdf',
    visibility: 'BUYER_PUBLISHED',
    pages: [
      {
        pageNumber: 1,
        text: 'Model LV-9000-IP66 industrial LED high bay luminaire delivers 160 lm/W luminous efficacy.\n\nWaterproof rating IP66 with die-cast aluminum heatsink and 5-year warranty.',
      },
      {
        pageNumber: 2,
        text: 'Certifications include CE, RoHS, and ENEC for European industrial warehouse lighting projects.',
      },
    ],
    ...overrides,
  }
}

describe('H4-01 先查事实账本（不走语义检索）', () => {
  it('传入 structuredIntent 与 factReader 时直接走 FACT_LEDGER_DIRECT，chunks 与 citedChunkIds 为空', async () => {
    const engine = createKnowledgeRetrievalEngine()
    engine.ingestDocument(makeDoc())

    const records: FactRecord[] = [
      {
        id: 'fact-wattage',
        subjectType: 'PRODUCT',
        subjectId: 'prod-lv9000',
        attributeKey: 'power_watts',
        value: { t: 'number', n: 200, unit: 'W' },
        status: 'CONFIRMED',
        riskLevel: 'MEDIUM',
        validUntil: null,
      },
      {
        id: 'fact-ip',
        subjectType: 'PRODUCT',
        subjectId: 'prod-lv9000',
        attributeKey: 'ip_rating',
        value: { t: 'enum', code: 'ip66' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2028-12-31',
      },
    ]
    const { reader, calls } = makeFakeFactReader(new Map([['PRODUCT:prod-lv9000', records]]))

    const result = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'What is the wattage and IP rating of LV-9000?',
      mode: 'BUYER_PUBLIC',
      structuredIntent: {
        kind: 'SPEC_OR_CERT_OR_TERM',
        subjectType: 'PRODUCT',
        subjectId: 'prod-lv9000',
      },
      factReader: reader,
    })

    expect(calls).toEqual([{ subjectType: 'PRODUCT', subjectId: 'prod-lv9000' }])
    expect(result.routeUsed).toBe('FACT_LEDGER_DIRECT')
    expect(result.facts).toHaveLength(2)
    expect(result.chunks).toEqual([])
    expect(result.citedChunkIds).toEqual([])
  })

  it('structuredIntent.attributeKeys 仅保留指定属性键的事实记录', async () => {
    const engine = createKnowledgeRetrievalEngine()
    const records: FactRecord[] = [
      {
        id: 'fact-cert',
        subjectType: 'CERTIFICATE',
        subjectId: 'cert-ce',
        attributeKey: 'cert_standard',
        value: { t: 'text', text: 'CE EN 60598' },
        status: 'CONFIRMED',
        riskLevel: 'HIGH',
        validUntil: '2027-06-30',
      },
      {
        id: 'fact-moq',
        subjectType: 'CERTIFICATE',
        subjectId: 'cert-ce',
        attributeKey: 'moq_units',
        value: { t: 'number', n: 50, unit: 'pcs' },
        status: 'CONFIRMED',
        riskLevel: 'LOW',
        validUntil: null,
      },
    ]
    const { reader } = makeFakeFactReader(new Map([['CERTIFICATE:cert-ce', records]]))

    const result = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'cert_standard',
      mode: 'MERCHANT_INTERNAL',
      structuredIntent: {
        kind: 'SPEC_OR_CERT_OR_TERM',
        subjectType: 'CERTIFICATE',
        subjectId: 'cert-ce',
        attributeKeys: ['cert_standard'],
      },
      factReader: reader,
    })

    expect(result.routeUsed).toBe('FACT_LEDGER_DIRECT')
    expect(result.facts.map((f) => f.id)).toEqual(['fact-cert'])
    expect(result.chunks).toEqual([])
  })

  it('传了 structuredIntent 但缺少 factReader 时抛 invalid_input', async () => {
    const engine = createKnowledgeRetrievalEngine()

    await expectAppErrorAsync(
      engine.search({
        tenantId: 'tenant-alpha',
        query: 'wattage',
        mode: 'BUYER_PUBLIC',
        structuredIntent: {
          kind: 'SPEC_OR_CERT_OR_TERM',
          subjectType: 'PRODUCT',
          subjectId: 'prod-lv9000',
        },
      }),
      'invalid_input',
    )
  })
})

describe('H4-02 文档语义分块与全文+向量混合检索', () => {
  it('ingestDocument 按页与段落切分文档，保留文件名与页码并生成确定性归一化向量', () => {
    const engine = createKnowledgeRetrievalEngine()
    const chunksA = engine.ingestDocument(makeDoc())
    const chunksB = engine.ingestDocument(makeDoc({ docId: 'doc-1-copy' }))

    expect(chunksA.length).toBeGreaterThanOrEqual(3)
    for (const chunk of chunksA) {
      expect(chunk.chunkId.length).toBeGreaterThan(0)
      expect(chunk.tenantId).toBe('tenant-alpha')
      expect(chunk.docId).toBe('doc-1')
      expect(chunk.fileName).toBe('led-highbay-datasheet.pdf')
      expect([1, 2]).toContain(chunk.pageNumber)
      expect(chunk.text.trim().length).toBeGreaterThan(0)
      expect(chunk.embedding.length).toBeGreaterThan(0)

      const norm = Math.sqrt(chunk.embedding.reduce((acc, v) => acc + v * v, 0))
      expect(norm).toBeCloseTo(1, 3)
    }

    expect(chunksA[0]?.embedding).toEqual(chunksB[0]?.embedding)
  })

  it('search 走 HYBRID_RAG 召回精确词项与语义相关段落，附带文件名、页码与 topK 限制', async () => {
    const engine = createKnowledgeRetrievalEngine()
    engine.ingestDocument(makeDoc())
    engine.ingestDocument(
      makeDoc({
        docId: 'doc-2',
        fileName: 'solar-street-light.pdf',
        pages: [{ pageNumber: 4, text: 'Solar street pole battery LiFePO4 36Ah with MPPT controller.' }],
      }),
    )

    const exactResult = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'LV-9000-IP66 aluminum heatsink',
      mode: 'BUYER_PUBLIC',
      topK: 2,
    })

    expect(exactResult.routeUsed).toBe('HYBRID_RAG')
    expect(exactResult.facts).toEqual([])
    expect(exactResult.chunks.length).toBeGreaterThan(0)
    expect(exactResult.chunks.length).toBeLessThanOrEqual(2)
    expect(exactResult.chunks[0]?.fileName).toBe('led-highbay-datasheet.pdf')
    expect(exactResult.chunks[0]?.pageNumber).toBe(1)
    expect(exactResult.chunks[0]?.score).toBeGreaterThan(0)
    expect(exactResult.citedChunkIds).toEqual(exactResult.chunks.map((c) => c.chunkId))

    const semanticResult = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'European warehouse lighting certificate ENEC',
      mode: 'BUYER_PUBLIC',
      topK: 2,
    })
    expect(semanticResult.chunks[0]?.fileName).toBe('led-highbay-datasheet.pdf')
    expect(semanticResult.chunks[0]?.pageNumber).toBe(2)
  })
})

describe('H4-03 强制租户隔离与买家公开可见性隔离', () => {
  it('硬指标：租户甲绝对检索不到租户乙的任何文档片段', async () => {
    const engine = createKnowledgeRetrievalEngine()

    engine.ingestDocument({
      docId: 'doc-alpha-1',
      tenantId: 'tenant-alpha',
      fileName: 'alpha-confidential.pdf',
      visibility: 'INTERNAL',
      pages: [{ pageNumber: 1, text: 'Alpha proprietary SKU ALPHA-X99-SECRET unit cost FOB Ningbo 18.5 USD.' }],
    })
    engine.ingestDocument({
      docId: 'doc-beta-1',
      tenantId: 'tenant-beta',
      fileName: 'beta-catalog.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 3, text: 'Beta flagship luminaire BETA-Z88-PRO 240W stadium floodlight.' }],
    })

    const alphaSearchingBeta = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'BETA-Z88-PRO stadium floodlight',
      mode: 'MERCHANT_INTERNAL',
    })
    expect(alphaSearchingBeta.chunks).toEqual([])
    expect(alphaSearchingBeta.citedChunkIds).toEqual([])

    const betaSearchingAlpha = await engine.search({
      tenantId: 'tenant-beta',
      query: 'ALPHA-X99-SECRET FOB Ningbo',
      mode: 'MERCHANT_INTERNAL',
    })
    expect(betaSearchingAlpha.chunks).toEqual([])
    expect(betaSearchingAlpha.citedChunkIds).toEqual([])

    const betaSearchingSelf = await engine.search({
      tenantId: 'tenant-beta',
      query: 'BETA-Z88-PRO',
      mode: 'BUYER_PUBLIC',
    })
    expect(betaSearchingSelf.chunks.length).toBe(1)
    expect(betaSearchingSelf.chunks[0]?.docId).toBe('doc-beta-1')
  })

  it('tenantId 为空串或仅空白时拒绝执行并抛 invalid_input', async () => {
    const engine = createKnowledgeRetrievalEngine()

    expectAppError(
      () =>
        engine.ingestDocument(
          makeDoc({
            tenantId: '   ',
          }),
        ),
      'invalid_input',
    )

    expectAppError(() => engine.deleteDocument('', 'doc-1'), 'invalid_input')
    expectAppError(() => engine.recordGenerationCitations({ tenantId: '', generationId: 'gen-1', chunkIds: [] }), 'invalid_input')
    expectAppError(() => engine.getGenerationCitations('  ', 'gen-1'), 'invalid_input')

    await expectAppErrorAsync(
      engine.search({
        tenantId: '',
        query: 'LV-9000',
        mode: 'BUYER_PUBLIC',
      }),
      'invalid_input',
    )
  })

  it('BUYER_PUBLIC 模式仅召回 BUYER_PUBLISHED 片段，彻底屏蔽 INTERNAL 内部文档', async () => {
    const engine = createKnowledgeRetrievalEngine()

    engine.ingestDocument({
      docId: 'doc-internal-cost',
      tenantId: 'tenant-alpha',
      fileName: 'internal-margin-sheet.xlsx',
      visibility: 'INTERNAL',
      pages: [{ pageNumber: 1, text: 'Secret factory floor cost MARGIN-FLOOR-4200 and supplier rebate rules.' }],
    })
    engine.ingestDocument({
      docId: 'doc-public-faq',
      tenantId: 'tenant-alpha',
      fileName: 'buyer-faq.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Public buyer warranty terms and standard delivery schedule.' }],
    })

    const buyerRes = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'MARGIN-FLOOR-4200 supplier rebate',
      mode: 'BUYER_PUBLIC',
    })
    expect(buyerRes.chunks.every((c) => c.docId !== 'doc-internal-cost')).toBe(true)
    expect(buyerRes.chunks).toEqual([])

    const internalRes = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'MARGIN-FLOOR-4200 supplier rebate',
      mode: 'MERCHANT_INTERNAL',
    })
    expect(internalRes.chunks.length).toBe(1)
    expect(internalRes.chunks[0]?.docId).toBe('doc-internal-cost')
  })
})

describe('H4-04 平台知识库出处与过期告警', () => {
  it('upsertPlatformKnowledge 覆盖同 ID 条目并按 today >= staleAfterDate 标记过期告警', () => {
    const engine = createKnowledgeRetrievalEngine()

    const certRule: PlatformKnowledgeEntry = {
      id: 'pk-ce-lvd',
      category: 'certification_rule',
      title: 'EU Low Voltage Directive 2014/35/EU',
      content: 'Applies to electrical equipment between 50V and 1000V AC.',
      sourceUrl: 'https://eur-lex.europa.eu/eli/dir/2014/35/oj',
      updatedAtDate: '2026-01-15',
      staleAfterDate: '2026-11-27',
    }
    const socialPolicy: PlatformKnowledgeEntry = {
      id: 'pk-linkedin-ads',
      category: 'social_policy',
      title: 'LinkedIn B2B Company Page Posting Policy',
      content: 'Prohibits misleading certification badges or unverified claims.',
      sourceUrl: 'https://www.linkedin.com/legal/ads-policy',
      updatedAtDate: '2026-10-01',
      staleAfterDate: '2027-04-01',
    }

    engine.upsertPlatformKnowledge(certRule)
    engine.upsertPlatformKnowledge(socialPolicy)
    engine.upsertPlatformKnowledge({
      ...certRule,
      content: 'Updated EU LVD guidance for industrial luminaires.',
    })

    const list = engine.listPlatformKnowledge('2026-11-27')
    expect(list).toHaveLength(2)

    const ceEntry = list.find((item) => item.id === 'pk-ce-lvd')
    const socialEntry = list.find((item) => item.id === 'pk-linkedin-ads')
    expect(ceEntry?.isStale).toBe(true)
    expect(ceEntry?.content).toContain('Updated EU LVD guidance')
    expect(ceEntry?.sourceUrl).toBe('https://eur-lex.europa.eu/eli/dir/2014/35/oj')
    expect(socialEntry?.isStale).toBe(false)
  })
})

describe('H4-05 文档重摄入覆盖更新与删除同步清理', () => {
  it('同一 (tenantId, docId) 重摄入后旧片段立即失效，仅新内容可检索', async () => {
    const engine = createKnowledgeRetrievalEngine()
    engine.ingestDocument({
      docId: 'doc-spec-v1',
      tenantId: 'tenant-alpha',
      fileName: 'spec.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Legacy model LEGACY-HALOGEN-500W discontinued edition.' }],
    })

    engine.ingestDocument({
      docId: 'doc-spec-v1',
      tenantId: 'tenant-alpha',
      fileName: 'spec-v2.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Nextgen model NEXTGEN-LED-300W ultra high efficiency.' }],
    })

    const oldSearch = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'LEGACY-HALOGEN-500W',
      mode: 'BUYER_PUBLIC',
    })
    expect(oldSearch.chunks).toEqual([])

    const newSearch = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'NEXTGEN-LED-300W',
      mode: 'BUYER_PUBLIC',
    })
    expect(newSearch.chunks).toHaveLength(1)
    expect(newSearch.chunks[0]?.fileName).toBe('spec-v2.pdf')
  })

  it('deleteDocument 删除本租户全部片段并返回删除数，重复删除返回 0', async () => {
    const engine = createKnowledgeRetrievalEngine()
    const chunks = engine.ingestDocument(makeDoc({ docId: 'doc-del-1' }))
    expect(chunks.length).toBeGreaterThan(0)

    const removed = engine.deleteDocument('tenant-alpha', 'doc-del-1')
    expect(removed).toBe(chunks.length)

    const afterDelete = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'LV-9000-IP66',
      mode: 'MERCHANT_INTERNAL',
    })
    expect(afterDelete.chunks).toEqual([])

    expect(engine.deleteDocument('tenant-alpha', 'doc-del-1')).toBe(0)
  })

  it('跨租户调用 deleteDocument 无法删除其他租户文档', async () => {
    const engine = createKnowledgeRetrievalEngine()
    engine.ingestDocument({
      docId: 'shared-doc-id',
      tenantId: 'tenant-beta',
      fileName: 'beta-only.pdf',
      visibility: 'BUYER_PUBLISHED',
      pages: [{ pageNumber: 1, text: 'Beta exclusive product BETA-SOLO-777.' }],
    })

    const crossRemoved = engine.deleteDocument('tenant-alpha', 'shared-doc-id')
    expect(crossRemoved).toBe(0)

    const betaRes = await engine.search({
      tenantId: 'tenant-beta',
      query: 'BETA-SOLO-777',
      mode: 'BUYER_PUBLIC',
    })
    expect(betaRes.chunks).toHaveLength(1)
  })
})

describe('H4-06 生成结果引用片段编号可追溯', () => {
  it('recordGenerationCitations 与 getGenerationCitations 按租户隔离保存并读取引用片段编号', async () => {
    const engine = createKnowledgeRetrievalEngine()
    engine.ingestDocument(makeDoc({ docId: 'doc-cite-1', tenantId: 'tenant-alpha' }))

    const res = await engine.search({
      tenantId: 'tenant-alpha',
      query: 'LV-9000-IP66 160 lm/W',
      mode: 'BUYER_PUBLIC',
      topK: 2,
    })
    expect(res.citedChunkIds.length).toBeGreaterThan(0)

    engine.recordGenerationCitations({
      tenantId: 'tenant-alpha',
      generationId: 'gen-page-001',
      chunkIds: res.citedChunkIds,
    })

    expect(engine.getGenerationCitations('tenant-alpha', 'gen-page-001')).toEqual(res.citedChunkIds)
    expect(engine.getGenerationCitations('tenant-beta', 'gen-page-001')).toEqual([])
  })

  it('引用不存在的 chunkId 或跨租户 chunkId 时抛 not_found', () => {
    const engine = createKnowledgeRetrievalEngine()
    const betaChunks = engine.ingestDocument(
      makeDoc({
        docId: 'doc-beta-cite',
        tenantId: 'tenant-beta',
      }),
    )
    const betaChunkId = betaChunks[0]?.chunkId ?? 'missing-chunk'

    expectAppError(
      () =>
        engine.recordGenerationCitations({
          tenantId: 'tenant-alpha',
          generationId: 'gen-cross-1',
          chunkIds: [betaChunkId],
        }),
      'not_found',
    )

    expectAppError(
      () =>
        engine.recordGenerationCitations({
          tenantId: 'tenant-alpha',
          generationId: 'gen-missing-1',
          chunkIds: ['nonexistent-chunk-999'],
        }),
      'not_found',
    )
  })
})
