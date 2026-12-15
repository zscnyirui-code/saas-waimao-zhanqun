import { AppError } from '@platform/core'
import type {
  HybridSearchQuery,
  HybridSearchResult,
  KnowledgeChunk,
  KnowledgeRetrievalEngine,
  PlatformKnowledgeEntry,
  SourceDocumentInput,
} from './h3-h4-types.ts'

const EMBEDDING_DIMS = 128

/** H4-03：所有租户作用域入口统一校验非空 tenantId */
function assertValidTenantId(tenantId: string): void {
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    throw new AppError('invalid_input', 'tenantId 不能为空或纯空白')
  }
}

/** 确定性 32 位 FNV-1a 哈希，用于特征哈希向量 */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** 提取中英文词项（同时拆分连字符与下划线子词以支持精确型号与语义词并存） */
function tokenizeWords(text: string): string[] {
  const normalized = text.toLowerCase()
  const tokens: string[] = []
  const wordMatches = normalized.match(/[a-z0-9]+(?:[-_./][a-z0-9]+)*/g) ?? []
  for (const token of wordMatches) {
    tokens.push(token)
    if (/[-_./]/.test(token)) {
      for (const part of token.split(/[-_./]+/)) {
        if (part.length > 0) tokens.push(part)
      }
    }
  }
  // 中文连续片段切分为单字与双字 bigram
  const cjkRuns = normalized.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i++) {
      tokens.push(run[i] ?? '')
      if (i + 1 < run.length) {
        tokens.push(run.slice(i, i + 2))
      }
    }
  }
  return tokens
}

/** 提取确定性特征并生成 L2 归一化 128 维向量（仅依赖文本内容，保证跨文档同文一致） */
function computeNormalizedEmbedding(text: string): readonly number[] {
  const vec = new Float64Array(EMBEDDING_DIMS)
  const words = tokenizeWords(text)

  const addFeature = (feature: string, weight: number) => {
    const h = fnv1a32(feature)
    const idx = h % EMBEDDING_DIMS
    const sign = (h & 0x80000000) !== 0 ? -1 : 1
    vec[idx] = (vec[idx] ?? 0) + sign * weight
  }

  for (const word of words) {
    addFeature(`w:${word}`, 2.0)
    // 字符 3-gram 兼顾词形变化（如 certificate / certifications）
    if (word.length >= 4 && /^[a-z0-9]+$/.test(word)) {
      for (let i = 0; i <= word.length - 3; i++) {
        addFeature(`g:${word.slice(i, i + 3)}`, 0.45)
      }
    }
  }

  let normSq = 0
  for (let i = 0; i < EMBEDDING_DIMS; i++) {
    const v = vec[i] ?? 0
    normSq += v * v
  }
  const norm = Math.sqrt(normSq)
  if (norm === 0) {
    const fallback = new Array<number>(EMBEDDING_DIMS).fill(0)
    fallback[0] = 1
    return fallback
  }

  const normalized = new Array<number>(EMBEDDING_DIMS)
  for (let i = 0; i < EMBEDDING_DIMS; i++) {
    normalized[i] = (vec[i] ?? 0) / norm
  }
  return normalized
}

function dotProduct(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length)
  let sum = 0
  for (let i = 0; i < len; i++) {
    sum += (a[i] ?? 0) * (b[i] ?? 0)
  }
  return sum
}

/** 按页与空行段落切分非空文本片段 */
function splitPageParagraphs(text: string): string[] {
  return text
    .split(/\r?\n\s*\r?\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
}

interface IndexedChunk {
  readonly chunk: KnowledgeChunk
  readonly termFreq: ReadonlyMap<string, number>
  readonly tokenCount: number
}

export function createKnowledgeRetrievalEngine(): KnowledgeRetrievalEngine {
  // 按 (tenantId, docId) 隔离保存分块；chunkById 用于 O(1) 校验引用归属；docRevisionByKey 单调递增区分改稿与删后重建版本
  const chunksByTenant = new Map<string, IndexedChunk[]>()
  const chunkById = new Map<string, KnowledgeChunk>()
  const docRevisionByKey = new Map<string, number>()
  const platformKnowledge = new Map<string, PlatformKnowledgeEntry>()
  const citationsByTenantGen = new Map<string, readonly string[]>()

  function removeTenantDocChunks(tenantId: string, docId: string): number {
    const existing = chunksByTenant.get(tenantId)
    if (!existing || existing.length === 0) return 0
    const kept: IndexedChunk[] = []
    let removed = 0
    for (const entry of existing) {
      if (entry.chunk.docId === docId) {
        chunkById.delete(entry.chunk.chunkId)
        removed += 1
      } else {
        kept.push(entry)
      }
    }
    if (kept.length === 0) {
      chunksByTenant.delete(tenantId)
    } else {
      chunksByTenant.set(tenantId, kept)
    }
    return removed
  }

  return {
    // H4-02 / H4-05：重摄入先清理旧片段，递增文档修订号，再按页与段落切分并计算确定性 L2 向量
    ingestDocument(doc: SourceDocumentInput): readonly KnowledgeChunk[] {
      assertValidTenantId(doc.tenantId)
      removeTenantDocChunks(doc.tenantId, doc.docId)

      const docKey = `${doc.tenantId}::${doc.docId}`
      const revision = (docRevisionByKey.get(docKey) ?? 0) + 1
      docRevisionByKey.set(docKey, revision)

      const created: KnowledgeChunk[] = []
      const tenantList = chunksByTenant.get(doc.tenantId) ?? []

      for (const page of doc.pages) {
        const paragraphs = splitPageParagraphs(page.text)
        for (let idx = 0; idx < paragraphs.length; idx++) {
          const text = paragraphs[idx] ?? ''
          const chunkId = `${doc.tenantId}::${doc.docId}::r${revision}::p${page.pageNumber}::c${idx}`
          const chunk: KnowledgeChunk = {
            chunkId,
            tenantId: doc.tenantId,
            docId: doc.docId,
            fileName: doc.fileName,
            pageNumber: page.pageNumber,
            visibility: doc.visibility,
            text,
            embedding: computeNormalizedEmbedding(text),
          }

          const tokens = tokenizeWords(text)
          const termFreq = new Map<string, number>()
          for (const t of tokens) {
            termFreq.set(t, (termFreq.get(t) ?? 0) + 1)
          }

          const indexed: IndexedChunk = {
            chunk,
            termFreq,
            tokenCount: tokens.length,
          }
          tenantList.push(indexed)
          chunkById.set(chunkId, chunk)
          created.push(chunk)
        }
      }

      if (tenantList.length > 0) {
        chunksByTenant.set(doc.tenantId, tenantList)
      }
      return created
    },

    // H4-05 / H4-03：仅允许删除当前租户下的指定文档片段
    deleteDocument(tenantId, docId): number {
      assertValidTenantId(tenantId)
      return removeTenantDocChunks(tenantId, docId)
    },

    // H4-04：登记或覆盖平台公共知识条目
    upsertPlatformKnowledge(entry) {
      platformKnowledge.set(entry.id, entry)
    },

    // H4-04：按 today >= staleAfterDate 标记过期告警
    listPlatformKnowledge(today) {
      return Array.from(platformKnowledge.values()).map((entry) => ({
        ...entry,
        isStale: today >= entry.staleAfterDate,
      }))
    },

    // H4-01 / H4-02 / H4-03：事实账本优先，其余走租户隔离+可见性隔离混合检索
    async search(input: HybridSearchQuery): Promise<HybridSearchResult> {
      assertValidTenantId(input.tenantId)

      // H4-01：结构化参数/证书/条款查询直接走事实账本
      if (input.structuredIntent) {
        if (!input.factReader) {
          throw new AppError('invalid_input', '传入 structuredIntent 时必须提供 factReader')
        }
        const confirmed = await input.factReader.confirmedFor(input.structuredIntent.subjectType, input.structuredIntent.subjectId)
        const allowedKeys = input.structuredIntent.attributeKeys
        const facts = allowedKeys !== undefined ? confirmed.filter((record) => allowedKeys.includes(record.attributeKey)) : confirmed
        return {
          routeUsed: 'FACT_LEDGER_DIRECT',
          facts,
          chunks: [],
          citedChunkIds: [],
        }
      }

      // H4-03：严格隔离租户与买家公开可见性
      const tenantChunks = chunksByTenant.get(input.tenantId) ?? []
      const candidates = input.mode === 'BUYER_PUBLIC' ? tenantChunks.filter((item) => item.chunk.visibility === 'BUYER_PUBLISHED') : tenantChunks

      const queryTokens = Array.from(new Set(tokenizeWords(input.query)))
      if (candidates.length === 0 || queryTokens.length === 0) {
        return {
          routeUsed: 'HYBRID_RAG',
          facts: [],
          chunks: [],
          citedChunkIds: [],
        }
      }

      const queryEmbedding = computeNormalizedEmbedding(input.query)
      const totalDocs = candidates.length
      const avgDocLen = candidates.reduce((sum, item) => sum + item.tokenCount, 0) / Math.max(1, totalDocs)

      // 计算查询词项在当前租户可见集合内的文档频率
      const docFreq = new Map<string, number>()
      for (const token of queryTokens) {
        let df = 0
        for (const item of candidates) {
          if ((item.termFreq.get(token) ?? 0) > 0) df += 1
        }
        docFreq.set(token, df)
      }

      const k1 = 1.2
      const b = 0.75
      const scored: {
        readonly chunk: KnowledgeChunk
        readonly score: number
      }[] = []

      for (const item of candidates) {
        let bm25 = 0
        let matchedTermCount = 0
        for (const token of queryTokens) {
          const tf = item.termFreq.get(token) ?? 0
          if (tf === 0) continue
          matchedTermCount += 1
          const df = docFreq.get(token) ?? 0
          // Lucene 风格正值 IDF，确保单文档小语料下仍严格为正
          const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5))
          const normLen = 1 - b + b * (item.tokenCount / Math.max(1, avgDocLen))
          bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * normLen))
        }

        const cosine = Math.max(0, dotProduct(queryEmbedding, item.chunk.embedding))

        // 过滤零词项命中且语义余弦相似度过低的无关文档，避免跨主题误召回
        if (matchedTermCount === 0 && cosine < 0.2) {
          continue
        }

        const normalizedBm25 = bm25 / (bm25 + 1.5)
        const hybridScore = 0.65 * normalizedBm25 + 0.35 * cosine
        if (hybridScore > 0) {
          scored.push({ chunk: item.chunk, score: hybridScore })
        }
      }

      scored.sort((a, b) => b.score - a.score)
      const topK = input.topK ?? 5
      const limited = scored.slice(0, Math.max(0, topK))
      const chunks = limited.map((entry) => ({
        chunkId: entry.chunk.chunkId,
        docId: entry.chunk.docId,
        fileName: entry.chunk.fileName,
        pageNumber: entry.chunk.pageNumber,
        text: entry.chunk.text,
        score: entry.score,
      }))

      return {
        routeUsed: 'HYBRID_RAG',
        facts: [],
        chunks,
        citedChunkIds: chunks.map((c) => c.chunkId),
      }
    },

    // H4-06：校验全部引用片段真实存在且归属当前租户后持久化绑定
    recordGenerationCitations(input) {
      assertValidTenantId(input.tenantId)
      for (const chunkId of input.chunkIds) {
        const chunk = chunkById.get(chunkId)
        if (!chunk || chunk.tenantId !== input.tenantId) {
          throw new AppError('not_found', `未找到归属租户 ${input.tenantId} 的引用片段 ${chunkId}`)
        }
      }
      citationsByTenantGen.set(`${input.tenantId}::${input.generationId}`, [...input.chunkIds])
    },

    // H4-06：按租户与生成编号隔离读取引用片段列表
    getGenerationCitations(tenantId, generationId) {
      assertValidTenantId(tenantId)
      return citationsByTenantGen.get(`${tenantId}::${generationId}`) ?? []
    },
  }
}
