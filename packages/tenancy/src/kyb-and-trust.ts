// A4 企业验证（KYB）、风险分层、信任分级能力闸门（T0/T1/T2）与 RESTRICTED 证照受控访问

import { randomUUID } from 'node:crypto'
import type { StaffRole, TrustCapability } from '@platform/core'
import { AppError, accessOf, applyMarkup, assertTrust, isCountryCode, isoDateSchema, STAFF_ROLES } from '@platform/core'
import type { MutableKybCase, TenancyStore } from './store.ts'
import { cloneKybCase, findActiveMembership, recordAudit, requireActiveContext, requireActiveTenant, requireNonEmptyString } from './store.ts'
import type { KybCaseRecord, KybDocumentRecord, KybSubmissionInput, TenancyService } from './types.ts'
import { KYB_REVIEW_INTERVAL_MS } from './types.ts'

/** A5-24 企业验证默认原价（2 USD = 2_000_000 micros） */
const DEFAULT_KYB_FEE_MICROS_USD = 2_000_000

/** A4-05 最终受益人最低持股比例门槛 */
const UBO_MIN_OWNERSHIP_PERCENT = 25

/** I1-08 有权审批企业验证案件的平台员工角色（排除普通 SUPPORT / FINANCE_OPS） */
const KYB_REVIEW_ALLOWED_STAFF_ROLES = new Set<StaffRole>(['PLATFORM_ADMIN', 'REVIEWER', 'OPERATIONS'])

const TRUST_CAPABILITY_MAP = {
  subdomain_noindex_publish: 'site.publish_subdomain',
  custom_domain: 'domain.bind_custom',
  social_autopublish: 'social.autopublish',
  cert_badge: 'site.certificate_badge',
  online_payment: 'payment.collect_online',
} as const satisfies Record<'subdomain_noindex_publish' | 'custom_domain' | 'social_autopublish' | 'cert_badge' | 'online_payment', TrustCapability>

// 与 0130 的三个国家代码列一致。只折叠 ASCII 小写，避免将 ß、ı 等字符转成合法代码。
function isKybCountryCode(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const code = value.trim()
  return code.length === 2 && isCountryCode(code.replace(/[a-z]/g, (letter) => letter.toUpperCase()))
}

function validateKybSubmission(input: KybSubmissionInput): void {
  if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.trim().length === 0) {
    throw new AppError('validation_failed', 'idempotencyKey 不能为空')
  }
  if (!isKybCountryCode(input.registrationCountry)) {
    throw new AppError('validation_failed', '注册国家代码无效')
  }
  if (typeof input.registrationNumber !== 'string' || input.registrationNumber.trim().length === 0) {
    throw new AppError('validation_failed', '企业注册号不能为空')
  }
  if (typeof input.legalName !== 'string' || input.legalName.trim().length === 0) {
    throw new AppError('validation_failed', '企业法定名称不能为空')
  }
  if (typeof input.legalRepresentative !== 'string' || input.legalRepresentative.trim().length === 0) {
    throw new AppError('validation_failed', '法定代表人不能为空')
  }
  if (typeof input.registeredAddress !== 'string' || input.registeredAddress.trim().length === 0) {
    throw new AppError('validation_failed', '注册地址不能为空')
  }
  if (typeof input.operatingAddress !== 'string' || input.operatingAddress.trim().length === 0) {
    throw new AppError('validation_failed', '实际经营地址不能为空')
  }
  if (!Array.isArray(input.documents) || input.documents.length === 0) {
    throw new AppError('validation_failed', '至少需要上传一份企业验证证明文件')
  }
  for (const doc of input.documents) {
    // Date.parse 会把 4 月 31 日等进位到下月。按原时区的日历日校验，避免转成 UTC 后跨日。
    const retainUntil = typeof doc.retainUntilIso === 'string' ? doc.retainUntilIso.trim() : ''
    if (
      !doc.docKind ||
      !doc.encryptedStorageKey?.trim() ||
      !isoDateSchema.safeParse(retainUntil.slice(0, 10)).success ||
      Number.isNaN(Date.parse(retainUntil))
    ) {
      throw new AppError('validation_failed', '验证文件元数据不完整或保留期格式非法')
    }
  }

  // A4-05 必须申报持股 >= 25% 的最终受益人，且持股总和不可超过 100%
  if (!Array.isArray(input.beneficialOwners) || input.beneficialOwners.length === 0) {
    throw new AppError('validation_failed', '至少需要申报一位持股 25% 及以上的最终受益人')
  }
  let totalOwnership = 0n
  let decimalPlaces = 0
  for (const owner of input.beneficialOwners) {
    if (!owner.name?.trim()) {
      throw new AppError('validation_failed', '最终受益人姓名不能为空')
    }
    if (!isKybCountryCode(owner.nationality) || !isKybCountryCode(owner.residencyCountry)) {
      throw new AppError('validation_failed', '最终受益人国籍或常住地国家代码无效')
    }
    if (!Number.isFinite(owner.ownershipPercent) || owner.ownershipPercent < UBO_MIN_OWNERSHIP_PERCENT || owner.ownershipPercent > 100) {
      throw new AppError('validation_failed', `最终受益人持股比例必须 >= ${UBO_MIN_OWNERSHIP_PERCENT}% 且 <= 100%`)
    }
    // 25 到 100 的有限数不会用指数记法。按实际小数位对齐为整数，避免误拒恰好 100% 或放过微小超额。
    const [whole, fraction = ''] = owner.ownershipPercent.toString().split('.')
    if (fraction.length > decimalPlaces) {
      totalOwnership *= 10n ** BigInt(fraction.length - decimalPlaces)
      decimalPlaces = fraction.length
    }
    totalOwnership += BigInt(`${whole}${fraction.padEnd(decimalPlaces, '0')}`)
  }
  if (totalOwnership > 100n * 10n ** BigInt(decimalPlaces)) {
    throw new AppError('validation_failed', '最终受益人持股比例总和不能超过 100%')
  }
}

type KybAndTrustService = Pick<
  TenancyService,
  'markFirstTopupCompleted' | 'submitKybCase' | 'reviewKybCaseByStaff' | 'appealKybCase' | 'readKybDocument' | 'assertTrustCapability' | 'checkKybReviewDue'
>

export function createKybAndTrustHandlers(store: TenancyStore): KybAndTrustService {
  const assertKybManageWrite = (ctx: Parameters<TenancyService['submitKybCase']>[0]) => {
    const { tenant, membership } = requireActiveContext(store, ctx)
    const access = accessOf({ role: membership.role, grants: membership.grants }, 'kyb.manage')
    if (access.level !== 'write') {
      throw new AppError('forbidden', `角色 ${membership.role} 无权提交或申诉企业验证`)
    }
    return { tenant, membership }
  }

  return {
    markFirstTopupCompleted(tenantId) {
      const tenant = store.tenants.get(tenantId)
      if (!tenant) {
        throw new AppError('not_found', `租户不存在: ${tenantId}`)
      }
      tenant.hasCompletedFirstTopup = true
    },

    async submitKybCase(ctx, input): Promise<KybCaseRecord> {
      const { tenant } = assertKybManageWrite(ctx)

      const trimmedIdem = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : ''
      if (trimmedIdem.length > 0) {
        const existingCaseId = store.kybIdem.get(`${tenant.id}:${trimmedIdem}`)
        if (existingCaseId) {
          const existing = store.kybCasesById.get(existingCaseId)
          if (existing) {
            return cloneKybCase(existing)
          }
        }
      }

      // A4-13 必须完成首次充值后才允许启动企业验证
      if (!tenant.hasCompletedFirstTopup) {
        throw new AppError('precondition_failed', '请先完成首次充值后再提交企业验证')
      }

      // 先校验输入字段与 UBO 规则，不合格不扣钱包费用
      validateKybSubmission(input)

      // A5-24 / A4-13 按次从钱包扣除加价后的 KYB 核验费用
      const baseFeeMicros = store.deps.kybFeeMicrosUsd ?? DEFAULT_KYB_FEE_MICROS_USD
      const chargedMicros = applyMarkup(baseFeeMicros)
      await store.deps.walletForTenant(tenant.id).charge({
        taskKey: 'kyb.submit',
        costMicrosUsd: chargedMicros,
        idempotencyKey: trimmedIdem,
        meta: {
          registrationCountry: input.registrationCountry.trim().toUpperCase(),
        },
      })

      // A4-07 制裁与受限地区筛查
      const screening = await store.deps.kybScreening.screenEntity({
        tenantId: tenant.id,
        legalName: input.legalName.trim(),
        country: input.registrationCountry.trim().toUpperCase(),
        beneficialOwners: input.beneficialOwners.map((o) => ({
          name: o.name.trim(),
          residencyCountry: o.residencyCountry.trim().toUpperCase(),
        })),
      })

      const addressesMatch = input.registeredAddress.trim().toLowerCase() === input.operatingAddress.trim().toLowerCase()
      let riskTier: MutableKybCase['riskTier'] = 'LOW'
      if (screening.sanctionHit) {
        riskTier = 'HIGH'
      } else if (screening.requiresManualReview || !input.domainOrCorporateEmailVerified || !addressesMatch) {
        riskTier = 'MEDIUM'
      }

      const nowMs = store.now().getTime()
      const nowIso = new Date(nowMs).toISOString()

      // A4-08 风险分层与 R1 内测全量人工复核开关
      let status: MutableKybCase['status'] = 'PENDING_REVIEW'
      let approvedAtIso: string | null = null
      let nextReviewDueIso: string | null = null

      if (riskTier === 'HIGH' || store.deps.forceManualKybInBeta) {
        status = 'PENDING_REVIEW'
      } else if (riskTier === 'MEDIUM') {
        status = 'NEEDS_SUPPLEMENT'
      } else {
        status = 'APPROVED'
        approvedAtIso = nowIso
        nextReviewDueIso = new Date(nowMs + KYB_REVIEW_INTERVAL_MS).toISOString()
        if (tenant.trustLevel === 'T0') {
          tenant.trustLevel = 'T1'
        }
      }

      const caseId = randomUUID()
      const docs: KybDocumentRecord[] = input.documents.map((doc) => ({
        id: randomUUID(),
        tenantId: tenant.id,
        caseId,
        docKind: doc.docKind,
        encryptedStorageKey: doc.encryptedStorageKey.trim(),
        retainUntilIso: doc.retainUntilIso.trim(),
      }))
      for (const doc of docs) {
        store.kybDocsById.set(doc.id, doc)
      }

      const kybCase: MutableKybCase = {
        id: caseId,
        tenantId: tenant.id,
        status,
        riskTier,
        sanctionHit: screening.sanctionHit,
        screeningRef: screening.screeningRef,
        appealUsed: false,
        approvedAtIso,
        nextReviewDueIso,
        rejectionReason: null,
        documents: docs,
      }
      store.kybCasesById.set(caseId, kybCase)
      store.kybIdem.set(`${tenant.id}:${trimmedIdem}`, caseId)

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'kyb.submitted',
        targetType: 'kyb_case',
        targetId: caseId,
        ip: ctx.ip ?? null,
        metadata: {
          riskTier,
          sanctionHit: screening.sanctionHit,
          status,
          chargedMicros,
          screeningRef: screening.screeningRef,
        },
      })

      return cloneKybCase(kybCase)
    },

    async reviewKybCaseByStaff(input): Promise<KybCaseRecord> {
      const staffId = requireNonEmptyString(input.staffId, 'staffId')
      const reason = requireNonEmptyString(input.reason, 'reason')
      const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
      const caseId = requireNonEmptyString(input.caseId, 'caseId')

      if (!(STAFF_ROLES as readonly string[]).includes(input.staffRole)) {
        throw new AppError('invalid_input', `非法平台员工角色: ${String(input.staffRole)}`)
      }
      if (!KYB_REVIEW_ALLOWED_STAFF_ROLES.has(input.staffRole)) {
        throw new AppError('forbidden', `平台员工角色 ${input.staffRole} 无权审批企业验证`)
      }

      const tenant = requireActiveTenant(store, tenantId)
      const kybCase = store.kybCasesById.get(caseId)
      if (!kybCase || kybCase.tenantId !== tenant.id) {
        throw new AppError('not_found', '企业验证案件不存在')
      }
      if (kybCase.status === 'REJECTED') {
        throw new AppError('invalid_state', '已拒绝的案件需由商户申诉后方可重新审批')
      }

      const nowMs = store.now().getTime()
      const nowIso = new Date(nowMs).toISOString()

      if (input.decision === 'APPROVE_T1') {
        kybCase.status = 'APPROVED'
        kybCase.approvedAtIso = nowIso
        kybCase.nextReviewDueIso = new Date(nowMs + KYB_REVIEW_INTERVAL_MS).toISOString()
        kybCase.rejectionReason = null
        if (tenant.trustLevel === 'T0') {
          tenant.trustLevel = 'T1'
        }
      } else if (input.decision === 'APPROVE_T2') {
        kybCase.status = 'APPROVED'
        kybCase.approvedAtIso = nowIso
        kybCase.nextReviewDueIso = new Date(nowMs + KYB_REVIEW_INTERVAL_MS).toISOString()
        kybCase.rejectionReason = null
        tenant.trustLevel = 'T2'
      } else if (input.decision === 'REQUIRE_SUPPLEMENT') {
        kybCase.status = 'NEEDS_SUPPLEMENT'
        kybCase.rejectionReason = reason
      } else if (input.decision === 'REJECT') {
        kybCase.status = 'REJECTED'
        kybCase.rejectionReason = reason
        kybCase.approvedAtIso = null
        kybCase.nextReviewDueIso = null
      } else {
        throw new AppError('invalid_input', `不支持的审批决策: ${String(input.decision)}`)
      }

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'STAFF', id: staffId },
        action: `kyb.reviewed.${input.decision.toLowerCase()}`,
        targetType: 'kyb_case',
        targetId: kybCase.id,
        metadata: {
          staffRole: input.staffRole,
          decision: input.decision,
          reason,
          trustLevel: tenant.trustLevel,
        },
      })

      return cloneKybCase(kybCase)
    },

    async appealKybCase(ctx, input): Promise<KybCaseRecord> {
      const { tenant } = assertKybManageWrite(ctx)
      const caseId = requireNonEmptyString(input.caseId, 'caseId')
      const supplementNote = requireNonEmptyString(input.supplementNote, 'supplementNote')

      const kybCase = store.kybCasesById.get(caseId)
      if (!kybCase || kybCase.tenantId !== tenant.id) {
        throw new AppError('not_found', '企业验证案件不存在')
      }
      // A4-12 仅允许补件申诉一次
      if (kybCase.appealUsed) {
        throw new AppError('conflict', '企业验证案件已使用过申诉机会，不可再次申诉')
      }
      if (kybCase.status !== 'REJECTED' && kybCase.status !== 'NEEDS_SUPPLEMENT') {
        throw new AppError('invalid_state', `当前状态 ${kybCase.status} 不允许发起申诉`)
      }

      kybCase.status = 'APPEALED'
      kybCase.appealUsed = true

      await recordAudit(store, {
        tenantId: tenant.id,
        actor: { type: 'USER', id: ctx.userId },
        action: 'kyb.appealed',
        targetType: 'kyb_case',
        targetId: kybCase.id,
        ip: ctx.ip ?? null,
        metadata: {
          hasSupplementNote: supplementNote.length > 0,
        },
      })

      return cloneKybCase(kybCase)
    },

    async readKybDocument(input): Promise<KybDocumentRecord> {
      const actorId = requireNonEmptyString(input.actorId, 'actorId')
      const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
      const documentId = requireNonEmptyString(input.documentId, 'documentId')
      const reason = requireNonEmptyString(input.reason, 'reason')

      const doc = store.kybDocsById.get(documentId)
      // 跨租户读取统一返回 not_found，不泄露文档存在性
      if (!doc || doc.tenantId !== tenantId) {
        throw new AppError('not_found', '企业验证证照不存在')
      }
      requireActiveTenant(store, tenantId)

      if (input.actorKind === 'MEMBER') {
        const membership = findActiveMembership(store, tenantId, actorId)
        if (!membership) {
          throw new AppError('forbidden', '成员身份无效，无权读取企业验证证照')
        }
        const access = accessOf({ role: membership.role, grants: membership.grants }, 'kyb.manage')
        if (access.level === 'none') {
          throw new AppError('forbidden', `角色 ${membership.role} 无权访问 RESTRICTED 证照文件`)
        }
      } else if (input.actorKind !== 'STAFF') {
        throw new AppError('invalid_input', `不支持的访问者类型: ${String(input.actorKind)}`)
      }

      // A4-11 / I1-09 每次读取 RESTRICTED 证照强制留痕（是谁、何时、原因）
      await recordAudit(store, {
        tenantId: doc.tenantId,
        actor: { type: input.actorKind === 'STAFF' ? 'STAFF' : 'USER', id: actorId },
        action: 'kyb_document.read',
        targetType: 'kyb_document',
        targetId: doc.id,
        metadata: {
          reason,
          readAtIso: store.now().toISOString(),
          caseId: doc.caseId,
          docKind: doc.docKind,
        },
      })

      return { ...doc }
    },

    assertTrustCapability(tenantId, capability) {
      const tenant = requireActiveTenant(store, tenantId)
      const mapped = TRUST_CAPABILITY_MAP[capability]
      if (!mapped) {
        throw new AppError('invalid_input', `未知信任分级能力: ${String(capability)}`)
      }
      assertTrust(tenant.trustLevel, mapped)
    },

    checkKybReviewDue(tenantId) {
      const tenant = store.tenants.get(tenantId)
      if (tenant?.status !== 'ACTIVE') {
        return false
      }
      const nowMs = store.now().getTime()
      let latestDueMs: number | null = null
      for (const kybCase of store.kybCasesById.values()) {
        if (kybCase.tenantId !== tenantId || kybCase.status !== 'APPROVED' || !kybCase.nextReviewDueIso) {
          continue
        }
        const dueMs = Date.parse(kybCase.nextReviewDueIso)
        if (latestDueMs === null || dueMs > latestDueMs) {
          latestDueMs = dueMs
        }
      }
      return latestDueMs !== null && nowMs >= latestDueMs
    },
  }
}
