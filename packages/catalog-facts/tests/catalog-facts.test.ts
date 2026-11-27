import type { Actor, AuditEntry, AuditSink, FactSubjectType, FactValue } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { CatalogFactsService } from '../src/index.ts'
import { createCatalogFactsService } from '../src/index.ts'

const TENANT_A = 'tenant-alpha'
const TENANT_B = 'tenant-beta'

const HUMAN_OWNER: Actor = { type: 'USER', id: 'user-owner-1' }
const HUMAN_ADMIN: Actor = { type: 'USER', id: 'user-admin-2' }
const AI_EXTRACTOR: Actor = { type: 'AI', id: 'intake.extract' }
const SYSTEM_WORKER: Actor = { type: 'SYSTEM', id: null }
const PROVIDER_BOT: Actor = { type: 'PROVIDER', id: 'legacy-importer' }
const BUYER_ACTOR: Actor = { type: 'BUYER', id: null }

function createTestAuditSink(): AuditSink & { readonly entries: AuditEntry[] } {
  const entries: AuditEntry[] = []
  return {
    entries,
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
}

function createHarness(): { service: CatalogFactsService; audit: AuditSink & { readonly entries: AuditEntry[] } } {
  const audit = createTestAuditSink()
  const service = createCatalogFactsService({ audit })
  return { service, audit }
}

async function expectAppErrorCode(promise: Promise<unknown>, expectedCodes: readonly string[]): Promise<AppError> {
  try {
    await promise
    throw new Error(`Expected AppError with code in [${expectedCodes.join(', ')}], but resolved`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(expectedCodes).toContain(appErr.code)
    return appErr
  }
}

describe('@platform/catalog-facts — B2 事实账本、证书到期、PIM、素材与术语记忆', () => {
  it('B2-03 硬红线：严禁 AI、SYSTEM、PROVIDER、BUYER 等非人类主体把事实确认成 CONFIRMED', async () => {
    const { service } = createHarness()
    const draft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'PRODUCT',
      subjectId: 'prod-1',
      attributeKey: 'beam_angle',
      value: { t: 'number', n: 120, unit: 'deg' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-spec-01',
    })
    expect(draft.status).toBe('DRAFT')

    for (const nonHuman of [AI_EXTRACTOR, SYSTEM_WORKER, PROVIDER_BOT, BUYER_ACTOR]) {
      await expectAppErrorCode(
        service.confirmFact({
          tenantId: TENANT_A,
          actor: nonHuman,
          factId: draft.id,
          confirmedAtIso: '2026-11-27T10:00:00.000Z',
        }),
        ['forbidden'],
      )
    }

    const stored = await service.readerForTenant(TENANT_A).getMany([draft.id])
    expect(stored.get(draft.id)?.status).toBe('DRAFT')
  })

  it('B2-03/B2-14 仅人类成员（USER）可确认事实，并记录确认人与审计日志', async () => {
    const { service, audit } = createHarness()
    const draft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'brand_tagline',
      value: { t: 'text', text: 'Industrial LED Lighting Manufacturer' },
      sourceKind: 'MERCHANT_INPUT',
    })

    const result = await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: draft.id,
      confirmedAtIso: '2026-11-27T10:30:00.000Z',
    })

    expect(result.confirmed.status).toBe('CONFIRMED')
    expect(result.confirmed.confirmedByUserId).toBe('user-owner-1')
    expect(result.confirmed.confirmedAtIso).toBe('2026-11-27T10:30:00.000Z')
    expect(result.supersededFactId).toBeNull()
    expect(result.affectedConsumers).toEqual([])

    const confirmAudit = audit.entries.find((e) => e.tenantId === TENANT_A && e.targetId === draft.id && e.actor.id === 'user-owner-1')
    expect(confirmAudit).toBeDefined()
  })

  it('B2-03 拒绝候选事实：非人类主体禁止拒绝，人类成员可置为 REJECTED', async () => {
    const { service } = createHarness()
    const draft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'PRODUCT',
      subjectId: 'prod-2',
      attributeKey: 'housing_color',
      value: { t: 'text', text: 'Silver' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-cat-02',
    })

    await expectAppErrorCode(
      service.rejectFact({
        tenantId: TENANT_A,
        actor: SYSTEM_WORKER,
        factId: draft.id,
        reason: 'auto reject not allowed',
      }),
      ['forbidden'],
    )

    const rejected = await service.rejectFact({
      tenantId: TENANT_A,
      actor: HUMAN_ADMIN,
      factId: draft.id,
      reason: 'outdated finish',
    })
    expect(rejected.status).toBe('REJECTED')
  })

  it('B2-02 抽取或导入来源缺少 sourceFileId 时抛 invalid_input', async () => {
    const { service } = createHarness()

    await expectAppErrorCode(
      service.createCandidateFact({
        tenantId: TENANT_A,
        actor: AI_EXTRACTOR,
        subjectType: 'PRODUCT',
        subjectId: 'prod-3',
        attributeKey: 'input_voltage',
        value: { t: 'text', text: 'AC 100-277V' },
        sourceKind: 'FILE_EXTRACTED',
      }),
      ['invalid_input'],
    )

    await expectAppErrorCode(
      service.createCandidateFact({
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        subjectType: 'PRODUCT',
        subjectId: 'prod-3',
        attributeKey: 'input_voltage',
        value: { t: 'text', text: 'AC 100-277V' },
        sourceKind: 'LEGACY_SITE_IMPORTED',
        sourceFileId: null,
      }),
      ['invalid_input'],
    )

    const merchantEntry = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'PRODUCT',
      subjectId: 'prod-3',
      attributeKey: 'input_voltage',
      value: { t: 'text', text: 'AC 100-277V' },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(merchantEntry.sourceFileId).toBeNull()
  })

  it('B2-03/B2-11 确认新事实时自动替代旧 CONFIRMED 为 SUPERSEDED，并列出受影响页面与报价消费者', async () => {
    const { service } = createHarness()
    const usageRecorder = service.usageRecorderForTenant(TENANT_A)
    const reader = service.readerForTenant(TENANT_A)

    const f1Draft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'PRODUCT',
      subjectId: 'prod-hb-100',
      attributeKey: 'wattage',
      value: { t: 'number', n: 100, unit: 'W' },
      sourceKind: 'MERCHANT_INPUT',
    })
    const f1Confirmed = (
      await service.confirmFact({
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        factId: f1Draft.id,
        confirmedAtIso: '2026-11-27T08:00:00.000Z',
      })
    ).confirmed

    await usageRecorder.replaceUsages({ type: 'PAGE_VERSION', id: 'page-1' }, [{ factId: f1Confirmed.id, pointer: '/blocks/0/wattage' }])
    await usageRecorder.replaceUsages({ type: 'QUOTE', id: 'q-1' }, [{ factId: f1Confirmed.id, pointer: '/lines/0/wattage' }])

    const f2Draft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'PRODUCT',
      subjectId: 'prod-hb-100',
      attributeKey: 'wattage',
      value: { t: 'number', n: 120, unit: 'W' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-datasheet-v2',
    })
    const f2Result = await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_ADMIN,
      factId: f2Draft.id,
      confirmedAtIso: '2026-11-27T09:00:00.000Z',
    })

    expect(f2Result.confirmed.id).toBe(f2Draft.id)
    expect(f2Result.confirmed.status).toBe('CONFIRMED')
    expect(f2Result.supersededFactId).toBe(f1Confirmed.id)
    expect(f2Result.affectedConsumers).toEqual(
      expect.arrayContaining([
        { type: 'PAGE_VERSION', id: 'page-1' },
        { type: 'QUOTE', id: 'q-1' },
      ]),
    )

    const activeList = await reader.confirmedFor('PRODUCT', 'prod-hb-100')
    expect(activeList.map((f) => f.id)).toEqual([f2Draft.id])

    const both = await reader.getMany([f1Confirmed.id, f2Draft.id])
    expect(both.get(f1Confirmed.id)?.status).toBe('SUPERSEDED')
    expect(both.get(f2Draft.id)?.status).toBe('CONFIRMED')
  })

  it('多租户隔离：租户 B 不可读取或操作租户 A 的事实', async () => {
    const { service } = createHarness()

    const factA = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'founded_year',
      riskLevel: 'HIGH',
      value: { t: 'number', n: 2012 },
      sourceKind: 'MERCHANT_INPUT',
      evidence: { evidenceFileId: 'biz-license-a', holderMatched: true },
    })
    await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: factA.id,
      confirmedAtIso: '2026-11-27T10:00:00.000Z',
    })

    const readerB = service.readerForTenant(TENANT_B)
    const lookupB = await readerB.getMany([factA.id])
    expect(lookupB.size).toBe(0)
    expect(await readerB.confirmedFor('COMPANY', null)).toEqual([])

    await expectAppErrorCode(
      service.confirmFact({
        tenantId: TENANT_B,
        actor: HUMAN_OWNER,
        factId: factA.id,
        confirmedAtIso: '2026-11-27T10:05:00.000Z',
      }),
      ['not_found', 'forbidden'],
    )
  })

  it('B2-05 高风险事实缺少证据文件时确认必须抛 precondition_failed', async () => {
    const { service } = createHarness()
    const highDraft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'FACTORY',
      subjectId: 'factory-1',
      attributeKey: 'monthly_capacity',
      riskLevel: 'HIGH',
      value: { t: 'number', n: 50000, unit: 'pcs' },
      sourceKind: 'MERCHANT_INPUT',
    })

    await expectAppErrorCode(
      service.confirmFact({
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        factId: highDraft.id,
        confirmedAtIso: '2026-11-27T11:00:00.000Z',
      }),
      ['precondition_failed'],
    )
  })

  it('B2-05 高风险事实证据一致性任一布尔字段为 false 时抛 precondition_failed，全通过方可确认', async () => {
    const { service } = createHarness()
    const highDraft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'CERTIFICATE',
      subjectId: 'cert-ul-1',
      attributeKey: 'ul_listing',
      riskLevel: 'HIGH',
      value: { t: 'text', text: 'UL 1598 Listed E123456' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-ul-pdf',
    })

    const badChecks = [
      { evidenceFileId: 'file-ul-pdf', certNumberMatched: false, holderMatched: true, modelMatched: true, expiryMatched: true },
      { evidenceFileId: 'file-ul-pdf', certNumberMatched: true, holderMatched: false, modelMatched: true, expiryMatched: true },
      { evidenceFileId: 'file-ul-pdf', certNumberMatched: true, holderMatched: true, modelMatched: false, expiryMatched: true },
      { evidenceFileId: 'file-ul-pdf', certNumberMatched: true, holderMatched: true, modelMatched: true, expiryMatched: false },
    ]

    for (const evidence of badChecks) {
      await expectAppErrorCode(
        service.confirmFact({
          tenantId: TENANT_A,
          actor: HUMAN_OWNER,
          factId: highDraft.id,
          confirmedAtIso: '2026-11-27T11:10:00.000Z',
          evidence,
        }),
        ['precondition_failed'],
      )
    }

    const ok = await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: highDraft.id,
      confirmedAtIso: '2026-11-27T11:15:00.000Z',
      evidence: {
        evidenceFileId: 'file-ul-pdf',
        certNumberMatched: true,
        holderMatched: true,
        modelMatched: true,
        expiryMatched: true,
      },
    })
    expect(ok.confirmed.status).toBe('CONFIRMED')
  })

  it('B2-06 原产地声明（country_of_origin 及东南亚制造表述）自动按 HIGH 风险强制证据校验', async () => {
    const { service } = createHarness()

    const originDraft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'PRODUCT',
      subjectId: 'prod-vn-1',
      attributeKey: 'country_of_origin',
      value: { t: 'text', text: 'Made in Vietnam' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-packing-list',
    })
    expect(originDraft.riskLevel).toBe('HIGH')

    const cnTextDraft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'FACTORY',
      subjectId: 'factory-my-1',
      attributeKey: 'manufacturing_claim',
      value: { t: 'text', text: '马来西亚制造组装基地' },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(cnTextDraft.riskLevel).toBe('HIGH')

    await expectAppErrorCode(
      service.confirmFact({
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        factId: originDraft.id,
        confirmedAtIso: '2026-11-27T12:00:00.000Z',
      }),
      ['precondition_failed'],
    )

    const confirmedOrigin = await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: originDraft.id,
      confirmedAtIso: '2026-11-27T12:05:00.000Z',
      evidence: {
        evidenceFileId: 'co-form-e-vn-01',
        holderMatched: true,
      },
    })
    expect(confirmedOrigin.confirmed.status).toBe('CONFIRMED')
  })

  it('B2-08 多文件抽取同一主体属性产生不同候选值时进入冲突列表，确认后消解', async () => {
    const { service } = createHarness()

    const candA = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'PRODUCT',
      subjectId: 'prod-led-9',
      attributeKey: 'lumen_efficacy',
      value: { t: 'number', n: 150, unit: 'lm/W' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-brochure-1',
    })
    const candB = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: AI_EXTRACTOR,
      subjectType: 'PRODUCT',
      subjectId: 'prod-led-9',
      attributeKey: 'lumen_efficacy',
      value: { t: 'number', n: 165, unit: 'lm/W' },
      sourceKind: 'FILE_EXTRACTED',
      sourceFileId: 'file-ies-report-2',
    })

    const conflictsA = service.listConflicts(TENANT_A)
    expect(conflictsA).toHaveLength(1)
    expect(conflictsA[0]?.attributeKey).toBe('lumen_efficacy')
    expect(conflictsA[0]?.candidates.map((c) => c.id)).toEqual(expect.arrayContaining([candA.id, candB.id]))
    expect(service.listConflicts(TENANT_B)).toEqual([])

    await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: candB.id,
      confirmedAtIso: '2026-11-27T12:30:00.000Z',
    })

    expect(service.listConflicts(TENANT_A)).toEqual([])
  })

  it('B2-14 exportFactsCsv 输出带表头且 RFC-4180 转义正确的本租户事实 CSV', async () => {
    const { service } = createHarness()

    const fA = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'PRODUCT',
      subjectId: 'prod-csv-1',
      attributeKey: 'driver_spec',
      value: { t: 'text', text: 'Isolated Driver, "Flicker-Free"' },
      sourceKind: 'MERCHANT_INPUT',
    })
    await service.confirmFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: fA.id,
      confirmedAtIso: '2026-11-27T13:00:00.000Z',
    })

    await service.createCandidateFact({
      tenantId: TENANT_B,
      actor: HUMAN_OWNER,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'secret_note',
      value: { t: 'text', text: 'Tenant-B-Only-Data' },
      sourceKind: 'MERCHANT_INPUT',
    })

    const csvA = service.exportFactsCsv(TENANT_A)
    const lines = csvA.trim().split(/\r?\n/)
    expect(lines.length).toBeGreaterThanOrEqual(2)
    expect(lines[0]).toContain('attributeKey')
    expect(csvA).toContain('"Isolated Driver, ""Flicker-Free"""')
    expect(csvA).not.toContain('Tenant-B-Only-Data')
  })

  it('B2-09 证书持证人校验：非本公司且无授权书强制 PRODUCED_BY_CERTIFIED_FACTORY，有授权书或自持可 DIRECT_CERTIFIED', async () => {
    const { service } = createHarness()

    const oemNoAuth = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CE-2026-001',
      standard: 'CE-LVD',
      issuer: 'TUV Rheinland',
      applicableModels: ['BL-HB-150W'],
      holderName: 'Dongguan OEM Factory Co., Ltd',
      tenantLegalName: 'Shenzhen BrightLight Trading Co., Ltd',
      hasAuthorizationDoc: false,
      validUntilDate: '2027-06-30',
      evidenceFileId: 'cert-pdf-001',
    })
    expect(oemNoAuth.certificate.isOwnCompanyHolder).toBe(false)
    expect(oemNoAuth.certificate.allowedStatementMode).toBe('PRODUCED_BY_CERTIFIED_FACTORY')
    expect(oemNoAuth.certificate.status).toBe('ACTIVE')

    const oemWithAuth = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CB-2026-002',
      standard: 'IEC 60598',
      issuer: 'SGS',
      applicableModels: ['BL-HB-150W'],
      holderName: 'Dongguan OEM Factory Co., Ltd',
      tenantLegalName: 'Shenzhen BrightLight Trading Co., Ltd',
      hasAuthorizationDoc: true,
      validUntilDate: '2027-06-30',
      evidenceFileId: 'cert-pdf-002',
    })
    expect(oemWithAuth.certificate.isOwnCompanyHolder).toBe(false)
    expect(oemWithAuth.certificate.allowedStatementMode).toBe('DIRECT_CERTIFIED')

    const ownCert = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'ROHS-2026-003',
      standard: 'RoHS 2.0',
      issuer: 'Intertek',
      applicableModels: ['BL-HB-150W'],
      holderName: 'Shenzhen BrightLight Trading Co., Ltd',
      tenantLegalName: 'Shenzhen BrightLight Trading Co., Ltd',
      hasAuthorizationDoc: false,
      validUntilDate: '2027-06-30',
      evidenceFileId: 'cert-pdf-003',
    })
    expect(ownCert.certificate.isOwnCompanyHolder).toBe(true)
    expect(ownCert.certificate.allowedStatementMode).toBe('DIRECT_CERTIFIED')
  })

  it('B2-10 证书到期巡检：准确命中 30 天与 7 天提醒分桶并隔离超出 30 天的证书', async () => {
    const { service } = createHarness()

    const cert31 = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CERT-31D',
      standard: 'CE',
      issuer: 'SGS',
      applicableModels: ['M1'],
      holderName: 'BrightLight Co.',
      tenantLegalName: 'BrightLight Co.',
      hasAuthorizationDoc: false,
      validUntilDate: '2026-12-28',
      evidenceFileId: 'ev-31',
    })
    const cert30 = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CERT-30D',
      standard: 'CE',
      issuer: 'SGS',
      applicableModels: ['M2'],
      holderName: 'BrightLight Co.',
      tenantLegalName: 'BrightLight Co.',
      hasAuthorizationDoc: false,
      validUntilDate: '2026-12-27',
      evidenceFileId: 'ev-30',
    })
    const cert8 = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CERT-8D',
      standard: 'CE',
      issuer: 'SGS',
      applicableModels: ['M3'],
      holderName: 'BrightLight Co.',
      tenantLegalName: 'BrightLight Co.',
      hasAuthorizationDoc: false,
      validUntilDate: '2026-12-05',
      evidenceFileId: 'ev-8',
    })
    const cert7 = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CERT-7D',
      standard: 'UL',
      issuer: 'UL',
      applicableModels: ['M4'],
      holderName: 'BrightLight Co.',
      tenantLegalName: 'BrightLight Co.',
      hasAuthorizationDoc: false,
      validUntilDate: '2026-12-04',
      evidenceFileId: 'ev-7',
    })
    const cert1 = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'CERT-1D',
      standard: 'FCC',
      issuer: 'FCC',
      applicableModels: ['M5'],
      holderName: 'BrightLight Co.',
      tenantLegalName: 'BrightLight Co.',
      hasAuthorizationDoc: false,
      validUntilDate: '2026-11-28',
      evidenceFileId: 'ev-1',
    })

    const sweep = await service.runCertificateExpirySweep(TENANT_A, '2026-11-27')
    expect(sweep.reminder30DaysCertIds).toEqual(expect.arrayContaining([cert30.certificate.id, cert8.certificate.id]))
    expect(sweep.reminder30DaysCertIds).not.toContain(cert31.certificate.id)
    expect(sweep.reminder30DaysCertIds).not.toContain(cert7.certificate.id)

    expect(sweep.reminder7DaysCertIds).toEqual(expect.arrayContaining([cert7.certificate.id, cert1.certificate.id]))
    expect(sweep.reminder7DaysCertIds).not.toContain(cert8.certificate.id)
    expect(sweep.expiredFactIds).toEqual([])
  })

  it('B2-10 证书到期当天自动将事实置为 EXPIRED，并列出待重发页面与待取消社媒帖子', async () => {
    const { service } = createHarness()
    const usageRecorder = service.usageRecorderForTenant(TENANT_A)
    const reader = service.readerForTenant(TENANT_A)

    const certToday = await service.registerCertificate({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      certNumber: 'ERP-EXP-TODAY',
      standard: 'ERP',
      issuer: 'Dekra',
      applicableModels: ['BL-99'],
      holderName: 'BrightLight Co.',
      tenantLegalName: 'BrightLight Co.',
      hasAuthorizationDoc: false,
      validUntilDate: '2026-11-27',
      evidenceFileId: 'ev-exp-today',
    })

    await usageRecorder.replaceUsages({ type: 'PAGE_VERSION', id: 'page-cert-wall' }, [{ factId: certToday.fact.id, pointer: '/trustBadges/0' }])
    await usageRecorder.replaceUsages({ type: 'SOCIAL_POST', id: 'post-queued-9' }, [{ factId: certToday.fact.id, pointer: '/claims/0' }])
    await usageRecorder.replaceUsages({ type: 'QUOTE', id: 'quote-3' }, [{ factId: certToday.fact.id, pointer: '/certs/0' }])

    const sweep = await service.runCertificateExpirySweep(TENANT_A, '2026-11-27')

    expect(sweep.expiredFactIds).toContain(certToday.fact.id)
    expect(sweep.affectedPageIdsToRepublish).toContain('page-cert-wall')
    expect(sweep.cancelledSocialPostIds).toContain('post-queued-9')

    const factMap = await reader.getMany([certToday.fact.id])
    expect(factMap.get(certToday.fact.id)?.status).toBe('EXPIRED')
    const confirmed = await reader.confirmedFor(certToday.fact.subjectType, certToday.fact.subjectId)
    expect(confirmed.find((f) => f.id === certToday.fact.id)).toBeUndefined()
  })

  it('B4 upsertProduct 支持多 SKU 变体创建与更新', () => {
    const { service } = createHarness()

    const created = service.upsertProduct({
      tenantId: TENANT_A,
      modelCode: 'BL-HB-150W',
      categoryCode: 'led-high-bay',
      variants: [
        { sku: 'BL-HB-150W-4000K', attributes: { cct: { t: 'number', n: 4000, unit: 'K' } } },
        { sku: 'BL-HB-150W-5000K', attributes: { cct: { t: 'number', n: 5000, unit: 'K' } } },
      ],
      primaryAssetId: 'asset-main-1',
    })

    expect(created.id).toBeTruthy()
    expect(created.tenantId).toBe(TENANT_A)
    expect(created.modelCode).toBe('BL-HB-150W')
    expect(created.variants).toHaveLength(2)
    expect(created.primaryAssetId).toBe('asset-main-1')

    const updated = service.upsertProduct({
      tenantId: TENANT_A,
      productId: created.id,
      modelCode: 'BL-HB-150W',
      categoryCode: 'led-high-bay',
      variants: [
        { sku: 'BL-HB-150W-4000K', attributes: { cct: { t: 'number', n: 4000, unit: 'K' } } },
        { sku: 'BL-HB-150W-5000K', attributes: { cct: { t: 'number', n: 5000, unit: 'K' } } },
        { sku: 'BL-HB-150W-6500K', attributes: { cct: { t: 'number', n: 6500, unit: 'K' } } },
      ],
      primaryAssetId: 'asset-main-2',
    })

    expect(updated.id).toBe(created.id)
    expect(updated.variants).toHaveLength(3)
    expect(updated.primaryAssetId).toBe('asset-main-2')
  })

  it('B5 registerAsset 拦截含第三方水印或超低分辨率素材（publishable: false）并放行合规高清图', () => {
    const { service } = createHarness()

    const clean = service.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-clean-hd',
      width: 1600,
      height: 1200,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    expect(clean.publishable).toBe(true)

    const watermarked = service.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-watermarked',
      width: 1600,
      height: 1200,
      origin: 'LICENSED_STOCK',
      hasThirdPartyWatermark: true,
    })
    expect(watermarked.publishable).toBe(false)

    const lowRes = service.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-tiny-thumb',
      width: 150,
      height: 150,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    expect(lowRes.publishable).toBe(false)
  })

  it('B5 registerAsset 同租户按 sha256 去重，跨租户彼此独立', () => {
    const { service } = createHarness()

    const first = service.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-same-file',
      width: 1200,
      height: 900,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    const duplicate = service.registerAsset({
      tenantId: TENANT_A,
      sha256: 'sha256-same-file',
      width: 1200,
      height: 900,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })
    const otherTenant = service.registerAsset({
      tenantId: TENANT_B,
      sha256: 'sha256-same-file',
      width: 1200,
      height: 900,
      origin: 'MERCHANT',
      hasThirdPartyWatermark: false,
    })

    expect(duplicate.id).toBe(first.id)
    expect(otherTenant.id).not.toBe(first.id)
  })

  it('B7 禁译词锁定：保护品牌名与型号不被翻译并在译后无损还原', () => {
    const { service } = createHarness()

    service.upsertGlossaryTerm({
      termKey: 'NovaLux',
      tenantId: TENANT_A,
      lockedDoNotTranslate: true,
      translations: {},
      sourceFactId: null,
    })
    service.upsertGlossaryTerm({
      termKey: 'NL-HB200',
      tenantId: TENANT_A,
      lockedDoNotTranslate: true,
      translations: {},
      sourceFactId: null,
    })

    const locked = service.applyGlossaryLocks(TENANT_A, 'de', 'Buy NovaLux NL-HB200 LED high bay')
    expect(locked.protectedText).not.toContain('NovaLux')
    expect(locked.protectedText).not.toContain('NL-HB200')

    const simulatedTranslation = locked.protectedText.replace('Buy', 'Kaufen Sie').replace('LED high bay', 'LED-Hallenstrahler')
    const restored = locked.restore(simulatedTranslation)
    expect(restored).toBe('Kaufen Sie NovaLux NL-HB200 LED-Hallenstrahler')
  })

  it('B7 标准术语表：按目标语言精准替换术语译名，且不串租户', () => {
    const { service } = createHarness()

    service.upsertGlossaryTerm({
      termKey: 'color rendering index',
      tenantId: TENANT_A,
      lockedDoNotTranslate: false,
      translations: { de: 'Farbwiedergabeindex', es: 'índice de reproducción cromática' },
      sourceFactId: 'fact-cri-1',
    })

    const lockedDe = service.applyGlossaryLocks(TENANT_A, 'de', 'High color rendering index for retail')
    const restoredDe = lockedDe.restore(lockedDe.protectedText.replace('High', 'Hoher').replace('for retail', 'für den Einzelhandel'))
    expect(restoredDe).toContain('Farbwiedergabeindex')

    const lockedTenantB = service.applyGlossaryLocks(TENANT_B, 'de', 'High color rendering index for retail')
    expect(lockedTenantB.protectedText).toContain('color rendering index')
  })

  it('B7 翻译记忆：同租户同语对精确命中，跨语言或跨租户隔离返回 null', () => {
    const { service } = createHarness()

    service.saveTranslationMemory(TENANT_A, 'en', 'de', 'IP65 waterproof industrial luminaire', 'Industrieleuchte mit Schutzart IP65')

    expect(service.lookupTranslationMemory(TENANT_A, 'en', 'de', 'IP65 waterproof industrial luminaire')).toBe('Industrieleuchte mit Schutzart IP65')
    expect(service.lookupTranslationMemory(TENANT_A, 'en', 'fr', 'IP65 waterproof industrial luminaire')).toBeNull()
    expect(service.lookupTranslationMemory(TENANT_B, 'en', 'de', 'IP65 waterproof industrial luminaire')).toBeNull()
  })

  it('B2-01/B2-03 非法事实值类型或非 DRAFT 状态再次确认时拒绝执行', async () => {
    const { service } = createHarness()

    const draft = await service.createCandidateFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      subjectType: 'PRODUCT' satisfies FactSubjectType,
      subjectId: 'prod-val-1',
      attributeKey: 'beam_range',
      value: { t: 'range', min: 30, max: 60, unit: 'deg' } satisfies FactValue,
      sourceKind: 'MERCHANT_INPUT',
    })

    await service.rejectFact({
      tenantId: TENANT_A,
      actor: HUMAN_OWNER,
      factId: draft.id,
      reason: 'duplicate',
    })

    await expectAppErrorCode(
      service.confirmFact({
        tenantId: TENANT_A,
        actor: HUMAN_OWNER,
        factId: draft.id,
        confirmedAtIso: '2026-11-27T14:00:00.000Z',
      }),
      ['invalid_transition', 'invalid_state'],
    )
  })
})
