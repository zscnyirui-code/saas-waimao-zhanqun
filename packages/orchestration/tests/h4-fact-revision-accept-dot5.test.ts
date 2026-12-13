// H4-01/02/05 与 B2-03：同一查询、同一个事实读取器，分别观察商户更正和公开资料换版。
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('已确认起订量从 500 改为 200 时立即取新事实，不等旧目录换版，也不由目录补齐未确认值', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.fn(() => {
    throw new Error('离线检索验收不应联网')
  })
  vi.stubGlobal('fetch', network)
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T01:00:00.000Z') })
  const model = vi.spyOn(runtime.modelGateway, 'invoke')
  const { tenancy, catalogFacts, knowledgeRetrieval } = runtime
  const ip = '192.0.2.41'
  const challenge = await tenancy.requestLoginOtp({ email: 'owner@h4.example.invalid', ip })
  if (!challenge.codeForLocalDevOnly) throw new Error('需要本地身份适配器的合成验证码')
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: challenge.challengeId,
    code: challenge.codeForLocalDevOnly,
    ip,
    userId: 'ad500004-3012-4487-9280-000000000001',
    tenantName: 'H4 Synthetic Fixtures',
    tenantSlug: 'h4-revision',
    idempotencyKey: 'h4-fact-revision-signup',
  })
  const tenantId = tenant.id
  const actor = { type: 'USER', id: owner.userId } as const
  const product = catalogFacts.upsertProduct({
    tenantId,
    modelCode: 'ALTO42',
    categoryCode: 'high-bay',
    variants: [{ sku: 'ALTO42-W', attributes: { finish: { t: 'text', text: 'white' } } }],
  })
  const subject = { subjectType: 'PRODUCT', subjectId: product.id } as const
  const candidate = (n: number) =>
    catalogFacts.createCandidateFact({
      tenantId,
      actor,
      ...subject,
      attributeKey: 'moq',
      value: { t: 'number', n, unit: 'pcs' },
      sourceKind: 'MERCHANT_INPUT',
    })
  const factReader = catalogFacts.readerForTenant(tenantId)
  const query = { tenantId, mode: 'BUYER_PUBLIC', query: 'ALTO42 minimum order quantity' } as const
  async function expectLedger(expected: { id: string; n: number } | null) {
    const result = await knowledgeRetrieval.search({
      ...query,
      factReader,
      structuredIntent: { kind: 'SPEC_OR_CERT_OR_TERM', ...subject, attributeKeys: ['moq'] },
    })
    expect(result.routeUsed).toBe('FACT_LEDGER_DIRECT')
    expect(result.chunks).toEqual([])
    expect(result.citedChunkIds).toEqual([])
    expect(result.facts).toEqual(
      expected
        ? [
            expect.objectContaining({
              id: expected.id,
              ...subject,
              attributeKey: 'moq',
              status: 'CONFIRMED',
              value: { t: 'number', n: expected.n, unit: 'pcs' },
            }),
          ]
        : [],
    )
  }

  const doc = { tenantId, docId: 'alto-catalog', visibility: 'BUYER_PUBLISHED', fileName: 'alto.pdf' } as const
  function index(pageNumber: number, text: string) {
    const chunks = knowledgeRetrieval.ingestDocument({ ...doc, pages: [{ pageNumber, text }] })
    expect(chunks).toHaveLength(1)
    const chunkId = chunks[0]?.chunkId
    expect(chunkId).toBeTruthy()
    return { docId: doc.docId, fileName: doc.fileName, chunkId, pageNumber, text }
  }
  async function expectCatalog(page: ReturnType<typeof index>) {
    const result = await knowledgeRetrieval.search(query)
    expect(result.routeUsed).toBe('HYBRID_RAG')
    expect(result.facts).toEqual([])
    expect(result.chunks).toEqual([expect.objectContaining(page)])
    expect(result.citedChunkIds).toEqual([page.chunkId])
  }

  // 阳性对照：同一问题走混合检索时确实能命中 500，但它不能替代商户确认。
  const oldPage = index(2, 'ALTO42 minimum order quantity: 500 pcs.')
  const first = await candidate(500)
  expect(first.status).toBe('DRAFT')
  await expectCatalog(oldPage)
  await expectLedger(null)

  const original = await catalogFacts.confirmFact({ tenantId, actor, factId: first.id, confirmedAtIso: '2026-12-13T01:01:00.000Z' })
  expect(original.supersededFactId).toBeNull()
  await expectLedger({ id: first.id, n: 500 })
  const revision = await candidate(200)
  expect(revision.status).toBe('DRAFT')
  expect(revision.id).not.toBe(first.id)
  await expectLedger({ id: first.id, n: 500 })

  const replacement = await catalogFacts.confirmFact({ tenantId, actor, factId: revision.id, confirmedAtIso: '2026-12-13T01:02:00.000Z' })
  expect(replacement.supersededFactId).toBe(first.id)
  const states = await factReader.getMany([first.id, revision.id])
  expect(states.get(first.id)?.status).toBe('SUPERSEDED')
  expect(states.get(revision.id)?.status).toBe('CONFIRMED')
  const current = { id: revision.id, n: 200 }
  await expectLedger(current)
  await expectCatalog(oldPage)

  // 目录稍后按同一文档编号换页并撤下；事实读取不依赖文档是否在线。
  const newPage = index(4, 'ALTO42 minimum order quantity: 200 pcs.')
  await expectCatalog(newPage)
  await expectLedger(current)
  expect(knowledgeRetrieval.deleteDocument(tenantId, doc.docId)).toBe(1)
  expect(await knowledgeRetrieval.search(query)).toEqual({ routeUsed: 'HYBRID_RAG', facts: [], chunks: [], citedChunkIds: [] })
  await expectLedger(current)
  expect(model).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
