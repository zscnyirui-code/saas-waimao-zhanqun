// B2 事实账本核心引擎：事实创建（B2-01/B2-02）、风险等级与原产地校验（B2-04/B2-06）、
// 人类确认铁律与证据一致性检查（B2-03/B2-05）、唯一 CONFIRMED 替代与使用追踪（B2-03/B2-11）、
// 冲突检测（B2-08）与 RFC-4180 CSV 导出（B2-14）。

import type { FactReader, FactRecord, FactRiskLevel, FactSubjectType, FactUsageRecorder, FactValue } from '@platform/core'
import { AppError, assertTransition, FACT_RISK_LEVELS, FACT_SUBJECT_TYPES, factMachine, isoDateSchema, parseFactValue } from '@platform/core'
import { APPLIANCE_PACK, GLOBAL_ATTRIBUTES, LIGHTING_PACK } from '@platform/industry-packs'
import {
  type CatalogFactsStore,
  cloneEvidence,
  cloneFact,
  consumerStorageKey,
  getOrCreateTenantBucket,
  type MutableLedgerFact,
  newUuid,
  recordAudit,
  requireHumanUserActor,
  requireIsoDate,
  requireNonEmptyString,
  subjectAttributeKey,
  toFactRecord,
  type UsageConsumerType,
  validateActorShape,
} from './store.ts'
import type { CatalogFactsService, FactConflictGroup, FactEvidenceBinding, FactSourceKind } from './types.ts'

const FACT_SOURCE_KINDS: readonly FactSourceKind[] = ['MERCHANT_INPUT', 'FILE_EXTRACTED', 'LEGACY_SITE_IMPORTED', 'DERIVED_CONVERSION']
const VALID_CONSUMER_TYPES: readonly UsageConsumerType[] = ['PAGE_VERSION', 'SOCIAL_POST', 'QUOTE', 'REPLY']

const RISK_RANK: Readonly<Record<FactRiskLevel, number>> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
}

const GLOBAL_RISK_BY_KEY: ReadonlyMap<string, FactRiskLevel> = new Map(
  GLOBAL_ATTRIBUTES.map((attr) => [attr.key, attr.key === 'origin_country' ? 'HIGH' : attr.riskLevel]),
)

// B2-04：只收录两个内置品类族的额定功率，不通过名称推断自定义属性或租户锁定版本。
const POWER_RISK_BY_KEY: ReadonlyMap<string, FactRiskLevel> = new Map(
  [...LIGHTING_PACK.attributes.filter((attr) => attr.key === 'wattage'), ...APPLIANCE_PACK.attributes.filter((attr) => attr.key === 'rated_power')]
    .filter((attr) => attr.layer === 'FAMILY' && attr.valueType === 'number' && attr.unit === 'W')
    .map((attr) => [attr.key, attr.riskLevel]),
)

// B6-03：只按小家电内置字典中三项明确的品类族定义抬高风险，不匹配自定义近似键。
const APPLIANCE_HIGH_RISK_KEYS: ReadonlySet<string> = new Set(
  APPLIANCE_PACK.attributes
    .filter(
      (attr) =>
        attr.familyCode === APPLIANCE_PACK.code &&
        attr.layer === 'FAMILY' &&
        attr.subcategoryCode === undefined &&
        attr.riskLevel === 'HIGH' &&
        ((attr.key === 'rated_voltage_frequency' && attr.valueType === 'text' && attr.unit === 'V/Hz') ||
          (attr.key === 'safety_protections' && attr.valueType === 'list' && attr.unit === undefined) ||
          (attr.key === 'energy_efficiency_rating' && attr.valueType === 'enum' && attr.unit === undefined)),
    )
    .map((attr) => attr.key),
)

// B6-06：只认内置细分品类中明确列为高风险的无线协议、食品接触材质键，不从自由文本推断行业。
const SENSITIVE_CLAIM_KEYS: ReadonlySet<string> = new Set(
  [
    { pack: LIGHTING_PACK, subcategory: 'smart_lighting', key: 'wireless_protocol' },
    { pack: APPLIANCE_PACK, subcategory: 'kitchen_appliance', key: 'food_contact_material' },
  ]
    .filter(({ pack, subcategory, key }) =>
      pack.attributes.some(
        (attr) =>
          attr.key === key &&
          attr.familyCode === pack.code &&
          attr.subcategoryCode === subcategory &&
          attr.layer === 'SUBCATEGORY' &&
          attr.valueType === 'list' &&
          attr.unit === undefined &&
          attr.riskLevel === 'HIGH',
      ),
    )
    .map(({ key }) => key),
)

// B2-04 / B2-06 高风险属性键（认证、专利、产能、成立年份、客户案例、原产地声明）
const HIGH_RISK_ATTRIBUTE_RE =
  /(?:^|_)(?:country_of_origin|origin_country|place_of_origin|origin|made_in|manufacturing_claim|certif\w*|ul_listing|ce_cert\w*|patent\w*|capacity|monthly_capacity|annual_capacity|production_capacity|founded_year|established_year|client_case\w*|case_study\w*)(?:$|_)/i

// B2-06 原产地与东南亚设厂/制造声明检测（英文与中文表述）
const ORIGIN_CLAIM_TEXT_RE =
  /\b(?:made|manufactured|produced|assembled|origin(?:ated)?)\s+(?:in|from)\b|\bcountry\s+of\s+origin\b|\b(?:vietnam|malaysia|thailand|indonesia|cambodia|singapore|philippines|myanmar|laos|southeast\s+asia)\b|原产(?:地|于)?|(?:越南|马来西亚|泰国|印度尼西亚|印尼|柬埔寨|新加坡|菲律宾|缅甸|老挝|东南亚)(?:制造|组装|生产|工厂|基地)?|(?:制造|组装)(?:基地|厂)/i

// 繁体地名可能只是寄送目的地，需与制造、组装等表述连用。
const TRADITIONAL_REGION = /(?:馬來西亞|泰國|印度尼西亞|菲律賓|緬甸|寮國|老撾|東南亞|臺灣|台灣)/u.source
const TRADITIONAL_ORIGIN_CLAIM_RE = new RegExp(
  String.raw`原產(?:地|於)|${TRADITIONAL_REGION}\s*(?:製造|組裝|生產|設廠|工廠)|(?:製造|組裝|生產)\s*於\s*${TRADITIONAL_REGION}`,
  'u',
)

// B2-04 绝对化用语检测
// A hash is not a word character: match a standalone #1 without treating part of a model ID as a rank.
const SUPERLATIVE_CLAIM_TEXT_RE =
  /\b(?:world'?s?\s+(?:largest|biggest|first|best|no\.?\s*1)|number\s+one)\b|(?<![\p{L}\p{M}\p{N}_#])#1(?![\p{L}\p{M}\p{N}_])|全球最大|全国第一|行业第一/iu

// “全國第一季”是时间范围，并非名次。
const TRADITIONAL_RANK_CLAIM_RE = /(?:全國|行業|業界)\s*第一\s*(?=$|\p{P}|名|品牌|供應商|廠商)/u

// B2-04：补齐明确的中文排名。范围和名次后还须有句界或商家称号，避免把“全球第一季”“全国最大功率”当作宣传。
const CHINESE_MARKET_RANK_RE =
  /(?:全球|世界|全[国國]|行[业業])\s*(?:第一名?|最大)\s*(?=$|[，。！？；、,.!?;」』”]|(?:的\s*)?(?:品牌|供[应應]商|[制製]造商|[厂廠]商))/u

function extractTextFragments(value: FactValue): string[] {
  if (value.t === 'text') return [value.text]
  if (value.t === 'list') {
    return value.items.filter((item): item is string => typeof item === 'string')
  }
  return []
}

/** B2-04 / B2-06 确定性计算事实风险等级下限，防止调用方降级绕过证据门槛 */
function resolveFactRiskLevel(subjectType: FactSubjectType, attributeKey: string, value: FactValue, requested?: FactRiskLevel): FactRiskLevel {
  if (requested !== undefined && !FACT_RISK_LEVELS.includes(requested)) {
    throw new AppError('invalid_input', `invalid riskLevel: ${String(requested)}`)
  }

  let floor: FactRiskLevel = GLOBAL_RISK_BY_KEY.get(attributeKey) ?? 'LOW'
  const powerFloor = POWER_RISK_BY_KEY.get(attributeKey)
  if (powerFloor && RISK_RANK[powerFloor] > RISK_RANK[floor]) floor = powerFloor

  if (
    subjectType === 'CERTIFICATE' ||
    subjectType === 'CASE' ||
    SENSITIVE_CLAIM_KEYS.has(attributeKey) ||
    APPLIANCE_HIGH_RISK_KEYS.has(attributeKey) ||
    HIGH_RISK_ATTRIBUTE_RE.test(attributeKey)
  ) {
    floor = 'HIGH'
  }

  if (floor !== 'HIGH') {
    for (const fragment of extractTextFragments(value)) {
      if (
        ORIGIN_CLAIM_TEXT_RE.test(fragment) ||
        TRADITIONAL_ORIGIN_CLAIM_RE.test(fragment) ||
        SUPERLATIVE_CLAIM_TEXT_RE.test(fragment) ||
        TRADITIONAL_RANK_CLAIM_RE.test(fragment) ||
        CHINESE_MARKET_RANK_RE.test(fragment)
      ) {
        floor = 'HIGH'
        break
      }
    }
  }

  const baseline: FactRiskLevel = requested ?? GLOBAL_RISK_BY_KEY.get(attributeKey) ?? 'MEDIUM'
  return RISK_RANK[floor] > RISK_RANK[baseline] ? floor : baseline
}

function validateEvidenceInput(evidence: FactEvidenceBinding | null | undefined): FactEvidenceBinding | null {
  if (evidence === undefined || evidence === null) return null
  if (typeof evidence.evidenceFileId !== 'string' || evidence.evidenceFileId.trim().length === 0) {
    throw new AppError('invalid_input', 'evidence.evidenceFileId must be a non-empty string')
  }
  for (const key of ['certNumberMatched', 'holderMatched', 'modelMatched', 'expiryMatched', 'thirdPartyHolderAuthorized'] as const) {
    if (evidence[key] !== undefined && typeof evidence[key] !== 'boolean') {
      throw new AppError('invalid_input', `evidence.${key} must be a boolean`)
    }
  }
  return {
    ...cloneEvidence(evidence),
    evidenceFileId: evidence.evidenceFileId.trim(),
  }
}

/** B2-05 高风险事实证据与一致性布尔字段全量核验 */
function assertHighRiskEvidenceSatisfied(evidence: FactEvidenceBinding | null): void {
  if (!evidence || evidence.evidenceFileId.trim().length === 0) {
    throw new AppError('precondition_failed', 'high-risk fact requires an evidence file before confirmation')
  }
  const consistencyChecks = [evidence.certNumberMatched, evidence.holderMatched, evidence.modelMatched, evidence.expiryMatched]
  if (consistencyChecks.some((flag) => flag === false)) {
    throw new AppError('precondition_failed', 'high-risk fact evidence consistency check failed')
  }
}

function canonicalizeFactValue(value: FactValue): string {
  switch (value.t) {
    case 'text':
      return JSON.stringify({ t: value.t, text: value.text, lang: value.lang ?? null })
    case 'number':
      return JSON.stringify({ t: value.t, n: value.n, unit: value.unit ?? null })
    case 'range':
      return JSON.stringify({ t: value.t, min: value.min ?? null, max: value.max ?? null, unit: value.unit ?? null })
    case 'enum':
      return JSON.stringify({ t: value.t, code: value.code })
    case 'date':
      return JSON.stringify({ t: value.t, date: value.date })
    case 'boolean':
      return JSON.stringify({ t: value.t, b: value.b })
    case 'list':
      return JSON.stringify({ t: value.t, items: value.items })
  }
}

function formatCsvValueCell(value: FactValue): string {
  switch (value.t) {
    case 'text':
      return value.text
    case 'number':
      return value.unit ? `${value.n} ${value.unit}` : String(value.n)
    case 'range': {
      const bounds =
        value.min !== undefined && value.max !== undefined ? `${value.min}-${value.max}` : value.min !== undefined ? `>=${value.min}` : `<=${value.max ?? ''}`
      return value.unit ? `${bounds} ${value.unit}` : bounds
    }
    case 'enum':
      return value.code
    case 'date':
      return value.date
    case 'boolean':
      return String(value.b)
    case 'list':
      return value.items.map(String).join('; ')
  }
}

/** B2-14 RFC-4180 CSV 单元格转义 */
function escapeCsvCell(raw: string | null | undefined): string {
  const s = raw ?? ''
  if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export function createFactLedgerHandlers(
  store: CatalogFactsStore,
): Pick<
  CatalogFactsService,
  'readerForTenant' | 'usageRecorderForTenant' | 'createCandidateFact' | 'confirmFact' | 'rejectFact' | 'listConflicts' | 'exportFactsCsv'
> {
  const readerForTenant = (tenantId: string): FactReader => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    return {
      async getMany(ids: readonly string[]): Promise<Map<string, FactRecord>> {
        const bucket = getOrCreateTenantBucket(store, normalizedTenant)
        const result = new Map<string, FactRecord>()
        for (const id of ids) {
          const entry = bucket.factsById.get(id)
          if (entry) {
            result.set(entry.id, toFactRecord(entry))
          }
        }
        return result
      },
      async confirmedFor(subjectType: FactSubjectType, subjectId: string | null): Promise<FactRecord[]> {
        const bucket = getOrCreateTenantBucket(store, normalizedTenant)
        const out: FactRecord[] = []
        for (const entry of bucket.factsById.values()) {
          if (entry.status === 'CONFIRMED' && entry.subjectType === subjectType && entry.subjectId === subjectId) {
            out.push(toFactRecord(entry))
          }
        }
        return out
      },
    }
  }

  const usageRecorderForTenant = (tenantId: string): FactUsageRecorder => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    return {
      async replaceUsages(consumer: { type: UsageConsumerType; id: string }, refs: readonly { factId: string; pointer: string }[]): Promise<void> {
        if (!VALID_CONSUMER_TYPES.includes(consumer.type)) {
          throw new AppError('invalid_input', `invalid consumer type: ${String(consumer.type)}`)
        }
        const consumerId = requireNonEmptyString(consumer.id, 'consumer.id')
        const normalizedRefs = refs.map((ref) => {
          const factId = requireNonEmptyString(ref.factId, 'ref.factId')
          if (typeof ref.pointer !== 'string' || (ref.pointer !== '' && !ref.pointer.startsWith('/'))) {
            throw new AppError('invalid_input', `invalid JSON pointer: ${String(ref.pointer)}`)
          }
          return { factId, pointer: ref.pointer }
        })

        const bucket = getOrCreateTenantBucket(store, normalizedTenant)
        const key = consumerStorageKey(consumer.type, consumerId)
        if (normalizedRefs.length === 0) {
          bucket.usagesByConsumer.delete(key)
          return
        }
        bucket.usagesByConsumer.set(key, {
          type: consumer.type,
          id: consumerId,
          refs: normalizedRefs,
        })
      },
    }
  }

  const createCandidateFact: CatalogFactsService['createCandidateFact'] = async (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const actor = validateActorShape(input.actor)
    if (actor.type === 'BUYER') {
      throw new AppError('forbidden', 'BUYER cannot propose candidate facts')
    }
    if (!FACT_SUBJECT_TYPES.includes(input.subjectType)) {
      throw new AppError('invalid_input', `invalid subjectType: ${String(input.subjectType)}`)
    }
    let subjectId: string | null = null
    if (input.subjectId !== null) {
      subjectId = requireNonEmptyString(input.subjectId, 'subjectId')
    }
    const attributeKey = requireNonEmptyString(input.attributeKey, 'attributeKey')
    // B2-01 强校验带类型标签的事实值
    const validatedValue = parseFactValue(input.value)

    if (!FACT_SOURCE_KINDS.includes(input.sourceKind)) {
      throw new AppError('invalid_input', `invalid sourceKind: ${String(input.sourceKind)}`)
    }

    // B2-02 抽取或导入来源必须关联原文件
    let sourceFileId: string | null = null
    if (input.sourceKind === 'FILE_EXTRACTED' || input.sourceKind === 'LEGACY_SITE_IMPORTED') {
      sourceFileId = requireNonEmptyString(input.sourceFileId, 'sourceFileId')
    } else if (input.sourceFileId !== undefined && input.sourceFileId !== null) {
      sourceFileId = requireNonEmptyString(input.sourceFileId, 'sourceFileId')
    }

    const sourceRowOrRegion =
      input.sourceRowOrRegion !== undefined && input.sourceRowOrRegion !== null
        ? requireNonEmptyString(input.sourceRowOrRegion, 'sourceRowOrRegion')
        : null
    const validUntil = input.validUntil !== undefined && input.validUntil !== null ? requireIsoDate(input.validUntil, 'validUntil') : null
    const evidence = validateEvidenceInput(input.evidence)
    const riskLevel = resolveFactRiskLevel(input.subjectType, attributeKey, validatedValue, input.riskLevel)

    const bucket = getOrCreateTenantBucket(store, tenantId)
    const entry: MutableLedgerFact = {
      id: newUuid(),
      tenantId,
      subjectType: input.subjectType,
      subjectId,
      attributeKey,
      value: validatedValue,
      status: 'DRAFT',
      riskLevel,
      validUntil,
      sourceKind: input.sourceKind,
      sourceFileId,
      sourceRowOrRegion,
      confirmedByUserId: null,
      confirmedAtIso: null,
      supersededByFactId: null,
      evidence,
    }
    bucket.factsById.set(entry.id, entry)

    await recordAudit(store, {
      tenantId,
      actor,
      action: 'fact.propose',
      targetType: 'fact',
      targetId: entry.id,
      metadata: {
        subjectType: entry.subjectType,
        attributeKey: entry.attributeKey,
        riskLevel: entry.riskLevel,
        sourceKind: entry.sourceKind,
      },
    })

    return cloneFact(entry)
  }

  const confirmFact: CatalogFactsService['confirmFact'] = async (input) => {
    // B2-03 硬红线：严禁非人类主体把事实确认成 CONFIRMED
    const { actor, userId } = requireHumanUserActor(input.actor, 'confirmFact')
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const factId = requireNonEmptyString(input.factId, 'factId')
    const confirmedAtIso = requireNonEmptyString(input.confirmedAtIso, 'confirmedAtIso')
    // Date.parse 会自动进位部分无效日。校验输入的原始日期，不转成可能跨日的 UTC 日期。
    const confirmDate = confirmedAtIso.slice(0, 10)
    if (!isoDateSchema.safeParse(confirmDate).success || Number.isNaN(Date.parse(confirmedAtIso))) {
      throw new AppError('invalid_input', 'confirmedAtIso must be a valid ISO datetime string')
    }

    const bucket = getOrCreateTenantBucket(store, tenantId)
    const fact = bucket.factsById.get(factId)
    if (!fact) {
      throw new AppError('not_found', `fact ${factId} not found in tenant ${tenantId}`)
    }

    // 状态机守卫：仅允许 DRAFT -> CONFIRMED
    assertTransition(factMachine, fact.status, 'CONFIRMED', 'human')

    if (fact.validUntil !== null && fact.validUntil <= confirmDate) {
      throw new AppError('precondition_failed', `fact ${fact.id} is already expired on ${confirmDate}`)
    }

    const incomingEvidence = input.evidence !== undefined ? validateEvidenceInput(input.evidence) : cloneEvidence(fact.evidence)

    // B2-05 / B2-06 高风险事实确认前必须通过证据与一致性检查
    if (fact.riskLevel === 'HIGH') {
      assertHighRiskEvidenceSatisfied(incomingEvidence)
    }

    // B2-03 / B2-11 同一主体同一属性仅允许一条活跃 CONFIRMED 事实，自动替代旧值为 SUPERSEDED
    const targetKey = subjectAttributeKey(fact.subjectType, fact.subjectId, fact.attributeKey)
    let supersededFactId: string | null = null
    const affectedConsumers: { type: string; id: string }[] = []

    for (const candidate of bucket.factsById.values()) {
      if (
        candidate.id !== fact.id &&
        candidate.status === 'CONFIRMED' &&
        subjectAttributeKey(candidate.subjectType, candidate.subjectId, candidate.attributeKey) === targetKey
      ) {
        assertTransition(factMachine, candidate.status, 'SUPERSEDED', 'human')
        candidate.status = 'SUPERSEDED'
        candidate.supersededByFactId = fact.id
        supersededFactId = candidate.id

        const seenConsumers = new Set<string>()
        for (const usage of bucket.usagesByConsumer.values()) {
          if (usage.refs.some((r) => r.factId === candidate.id)) {
            const cKey = consumerStorageKey(usage.type, usage.id)
            if (!seenConsumers.has(cKey)) {
              seenConsumers.add(cKey)
              affectedConsumers.push({ type: usage.type, id: usage.id })
            }
          }
        }
        break
      }
    }

    fact.status = 'CONFIRMED'
    fact.confirmedByUserId = userId
    fact.confirmedAtIso = confirmedAtIso
    fact.evidence = incomingEvidence

    // B2-14 审计记录
    await recordAudit(store, {
      tenantId,
      actor,
      action: 'fact.confirm',
      targetType: 'fact',
      targetId: fact.id,
      metadata: {
        supersededFactId,
        riskLevel: fact.riskLevel,
        affectedConsumerCount: affectedConsumers.length,
      },
    })

    return {
      confirmed: cloneFact(fact),
      supersededFactId,
      affectedConsumers,
    }
  }

  const rejectFact: CatalogFactsService['rejectFact'] = async (input) => {
    // B2-03 拒绝候选事实也只能由人类成员执行
    const { actor } = requireHumanUserActor(input.actor, 'rejectFact')
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const factId = requireNonEmptyString(input.factId, 'factId')
    const reason = requireNonEmptyString(input.reason, 'reason')

    const bucket = getOrCreateTenantBucket(store, tenantId)
    const fact = bucket.factsById.get(factId)
    if (!fact) {
      throw new AppError('not_found', `fact ${factId} not found in tenant ${tenantId}`)
    }

    assertTransition(factMachine, fact.status, 'REJECTED', 'human')
    fact.status = 'REJECTED'

    await recordAudit(store, {
      tenantId,
      actor,
      action: 'fact.reject',
      targetType: 'fact',
      targetId: fact.id,
      metadata: { reason },
    })

    return cloneFact(fact)
  }

  /** B2-08 检测同一租户同一主体同一属性下存在不同候选值的 DRAFT 冲突组 */
  const listConflicts = (tenantId: string): readonly FactConflictGroup[] => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const bucket = getOrCreateTenantBucket(store, normalizedTenant)

    const groups = new Map<
      string,
      {
        subjectType: FactSubjectType
        subjectId: string | null
        attributeKey: string
        candidates: MutableLedgerFact[]
        distinctValues: Set<string>
      }
    >()

    for (const fact of bucket.factsById.values()) {
      if (fact.status !== 'DRAFT') continue
      const key = subjectAttributeKey(fact.subjectType, fact.subjectId, fact.attributeKey)
      let group = groups.get(key)
      if (!group) {
        group = {
          subjectType: fact.subjectType,
          subjectId: fact.subjectId,
          attributeKey: fact.attributeKey,
          candidates: [],
          distinctValues: new Set<string>(),
        }
        groups.set(key, group)
      }
      group.candidates.push(fact)
      group.distinctValues.add(canonicalizeFactValue(fact.value))
    }

    const conflicts: FactConflictGroup[] = []
    for (const group of groups.values()) {
      if (group.candidates.length >= 2 && group.distinctValues.size >= 2) {
        conflicts.push({
          subjectType: group.subjectType,
          subjectId: group.subjectId,
          attributeKey: group.attributeKey,
          candidates: group.candidates.map(cloneFact),
        })
      }
    }
    return conflicts
  }

  /** B2-14 导出本租户事实账本 CSV（RFC-4180 转义） */
  const exportFactsCsv = (tenantId: string): string => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const bucket = getOrCreateTenantBucket(store, normalizedTenant)

    const headers = [
      'id',
      'tenantId',
      'subjectType',
      'subjectId',
      'attributeKey',
      'valueType',
      'value',
      'sourceRowOrRegion',
      'status',
      'riskLevel',
      'sourceKind',
      'sourceFileId',
      'validUntil',
      'confirmedByUserId',
      'confirmedAtIso',
      'supersededByFactId',
      'evidenceFileId',
    ]

    const rows: string[] = [headers.join(',')]
    for (const fact of bucket.factsById.values()) {
      const cells = [
        fact.id,
        fact.tenantId,
        fact.subjectType,
        fact.subjectId,
        fact.attributeKey,
        fact.value.t,
        formatCsvValueCell(fact.value),
        fact.sourceRowOrRegion,
        fact.status,
        fact.riskLevel,
        fact.sourceKind,
        fact.sourceFileId,
        fact.validUntil,
        fact.confirmedByUserId,
        fact.confirmedAtIso,
        fact.supersededByFactId,
        fact.evidence?.evidenceFileId ?? null,
      ]
      rows.push(cells.map(escapeCsvCell).join(','))
    }
    return rows.join('\r\n')
  }

  return {
    readerForTenant,
    usageRecorderForTenant,
    createCandidateFact,
    confirmFact,
    rejectFact,
    listConflicts,
    exportFactsCsv,
  }
}
