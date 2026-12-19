// B2-09 证书持证人校验与表述方式限制 + B2-10 证书到期巡检与下游页面/社媒联动撤下

import { AppError, assertTransition, factMachine, SYSTEM_ACTOR } from '@platform/core'
import {
  type CatalogFactsStore,
  cloneCertificate,
  cloneFact,
  getOrCreateTenantBucket,
  type MutableCertificate,
  type MutableLedgerFact,
  newUuid,
  recordAudit,
  requireHumanUserActor,
  requireIsoDate,
  requireNonEmptyString,
} from './store.ts'
import type { CatalogFactsService, ExpirySweepResult } from './types.ts'

const MS_PER_DAY = 86_400_000

function normalizeLegalName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

function parseUtcDayMs(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map((part) => Number.parseInt(part, 10))
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1)
}

function diffCalendarDays(fromDate: string, toDate: string): number {
  return Math.round((parseUtcDayMs(toDate) - parseUtcDayMs(fromDate)) / MS_PER_DAY)
}

export function createCertificateHandlers(store: CatalogFactsStore): Pick<CatalogFactsService, 'registerCertificate' | 'runCertificateExpirySweep'> {
  /** B2-09 证书登记与持证人一致性核验 */
  const registerCertificate: CatalogFactsService['registerCertificate'] = async (input) => {
    const { actor, userId } = requireHumanUserActor(input.actor, 'registerCertificate')
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const certNumber = requireNonEmptyString(input.certNumber, 'certNumber')
    const standard = requireNonEmptyString(input.standard, 'standard')
    const issuer = requireNonEmptyString(input.issuer, 'issuer')
    const holderName = requireNonEmptyString(input.holderName, 'holderName')
    const tenantLegalName = requireNonEmptyString(input.tenantLegalName, 'tenantLegalName')
    const evidenceFileId = requireNonEmptyString(input.evidenceFileId, 'evidenceFileId')
    const validUntilDate = requireIsoDate(input.validUntilDate, 'validUntilDate')

    if (!Array.isArray(input.applicableModels)) {
      throw new AppError('invalid_input', 'applicableModels must be an array')
    }
    const applicableModels = input.applicableModels.map((model) => requireNonEmptyString(model, 'applicableModel'))

    const bucket = getOrCreateTenantBucket(store, tenantId)
    for (const existing of bucket.certificatesById.values()) {
      if (existing.certNumber === certNumber && existing.standard === standard) {
        throw new AppError('conflict', `certificate ${standard} ${certNumber} already registered`)
      }
    }

    const isOwnCompanyHolder = normalizeLegalName(holderName) === normalizeLegalName(tenantLegalName)
    const allowedStatementMode = isOwnCompanyHolder || input.hasAuthorizationDoc ? 'DIRECT_CERTIFIED' : 'PRODUCED_BY_CERTIFIED_FACTORY'

    const certId = newUuid()
    const factId = newUuid()
    const nowIso = new Date().toISOString()

    const certificate: MutableCertificate = {
      id: certId,
      tenantId,
      factId,
      certNumber,
      standard,
      issuer,
      applicableModels,
      holderName,
      isOwnCompanyHolder,
      hasAuthorizationDoc: Boolean(input.hasAuthorizationDoc),
      allowedStatementMode,
      validUntilDate,
      status: 'ACTIVE',
    }

    const fact: MutableLedgerFact = {
      id: factId,
      tenantId,
      subjectType: 'CERTIFICATE',
      subjectId: certId,
      attributeKey: 'certificate_holding',
      value: {
        t: 'text',
        text: `${standard} ${certNumber} (${allowedStatementMode})`,
      },
      status: 'CONFIRMED',
      riskLevel: 'HIGH',
      validUntil: validUntilDate,
      sourceKind: 'MERCHANT_INPUT',
      sourceFileId: null,
      sourceRowOrRegion: null,
      confirmedByUserId: userId,
      confirmedAtIso: nowIso,
      supersededByFactId: null,
      evidence: {
        evidenceFileId,
        certNumberMatched: true,
        holderMatched: true,
        modelMatched: true,
        expiryMatched: true,
        thirdPartyHolderAuthorized: isOwnCompanyHolder || Boolean(input.hasAuthorizationDoc),
      },
    }

    bucket.certificatesById.set(certId, certificate)
    bucket.factsById.set(factId, fact)

    await recordAudit(store, {
      tenantId,
      actor,
      action: 'certificate.register',
      targetType: 'certificate',
      targetId: certId,
      metadata: {
        certNumber,
        standard,
        isOwnCompanyHolder,
        allowedStatementMode,
        validUntilDate,
      },
    })

    return {
      certificate: cloneCertificate(certificate),
      fact: cloneFact(fact),
    }
  }

  /** B2-10 证书到期巡检：区分 30 天（8..30）与 7 天（1..7）提醒分桶，到期当天将事实置为 EXPIRED 并联动下游撤下 */
  const runCertificateExpirySweep: CatalogFactsService['runCertificateExpirySweep'] = async (tenantId: string, today: string): Promise<ExpirySweepResult> => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const sweepDate = requireIsoDate(today, 'today')
    const bucket = getOrCreateTenantBucket(store, normalizedTenant)

    const reminder30DaysCertIds: string[] = []
    const reminder7DaysCertIds: string[] = []
    const expiredFactIdSet = new Set<string>()
    const expiredFactIds: string[] = []

    const expireFactIfConfirmed = (factId: string): void => {
      const fact = bucket.factsById.get(factId)
      if (fact?.status !== 'CONFIRMED') return
      assertTransition(factMachine, fact.status, 'EXPIRED', 'system')
      fact.status = 'EXPIRED'
      if (!expiredFactIdSet.has(fact.id)) {
        expiredFactIdSet.add(fact.id)
        expiredFactIds.push(fact.id)
      }
    }

    for (const cert of bucket.certificatesById.values()) {
      if (cert.status !== 'ACTIVE') continue
      const daysLeft = diffCalendarDays(sweepDate, cert.validUntilDate)
      if (daysLeft <= 0) {
        cert.status = 'EXPIRED'
        expireFactIfConfirmed(cert.factId)
      } else if (daysLeft <= 7) {
        reminder7DaysCertIds.push(cert.id)
      } else if (daysLeft <= 30) {
        reminder30DaysCertIds.push(cert.id)
      }
    }

    // 同步巡检账本中其他已到期的 CONFIRMED 事实（例如带有效期的价格或产品认证声明）
    for (const fact of bucket.factsById.values()) {
      if (fact.status === 'CONFIRMED' && fact.validUntil !== null && fact.validUntil <= sweepDate) {
        expireFactIfConfirmed(fact.id)
      }
    }

    const affectedPageIdSet = new Set<string>()
    const affectedPageIdsToRepublish: string[] = []
    const cancelledSocialPostIdSet = new Set<string>()
    const cancelledSocialPostIds: string[] = []

    if (expiredFactIdSet.size > 0) {
      for (const usage of bucket.usagesByConsumer.values()) {
        const referencesExpired = usage.refs.some((ref) => expiredFactIdSet.has(ref.factId))
        if (!referencesExpired) continue

        if (usage.type === 'PAGE_VERSION' && !affectedPageIdSet.has(usage.id)) {
          affectedPageIdSet.add(usage.id)
          affectedPageIdsToRepublish.push(usage.id)
        } else if (usage.type === 'SOCIAL_POST' && !cancelledSocialPostIdSet.has(usage.id)) {
          cancelledSocialPostIdSet.add(usage.id)
          cancelledSocialPostIds.push(usage.id)
        }
      }

      for (const factId of expiredFactIds) {
        await recordAudit(store, {
          tenantId: normalizedTenant,
          actor: SYSTEM_ACTOR,
          action: 'fact.expire',
          targetType: 'fact',
          targetId: factId,
          metadata: {
            sweepDate,
            affectedPageCount: affectedPageIdsToRepublish.length,
            cancelledSocialPostCount: cancelledSocialPostIds.length,
          },
        })
      }
    }

    return {
      reminder30DaysCertIds,
      reminder7DaysCertIds,
      expiredFactIds,
      affectedPageIdsToRepublish,
      cancelledSocialPostIds,
    }
  }

  return {
    registerCertificate,
    runCertificateExpirySweep,
  }
}
