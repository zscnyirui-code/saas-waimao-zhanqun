// 支付沙箱证据回放与演示种子构建器（纯净 RSC/共享边界，严禁添加 use client）：
// - 当未配置生产支付网关接入开关与商户标识时，诚实默认 sandboxMode: true；
// - 生成三笔代表性跨境外贸拒付专案（缺物流签收待补交、三项齐备待提交且含待异体复核申请、已过举证截止期封存）；
// - 所有沙箱回执显式携带 sandboxMode: true，绝不伪造生产清算机构回执。

import {
  type ChargebackActionReceipt,
  type ChargebackCaseRecord,
  type ChargebackCasesSnapshot,
  type ChargebackCurrency,
  canRoleMutateChargebackCases,
  formatMalaysiaDateTime,
  formatMinorCurrencyAmount,
  toDomSafeKey,
  toShortEntityRef,
} from './chargeback-case-model'

const SEED_CASE_UUID_ALPHA = 'e1000000-0000-4000-8000-000000000111'
const SEED_CASE_UUID_BRAVO = 'e1000000-0000-4000-8000-000000000222'
const SEED_CASE_UUID_CHARLIE = 'e1000000-0000-4000-8000-000000000333'

const SEED_TENANT_UUID_ALPHA = 'f2000000-0000-4000-8000-000000000411'
const SEED_TENANT_UUID_BRAVO = 'f2000000-0000-4000-8000-000000000422'
const SEED_TENANT_UUID_CHARLIE = 'f2000000-0000-4000-8000-000000000433'

const SEED_PEER_STAFF_UUID = 'a1000000-0000-4000-8000-000000000999'
const DEFAULT_ANCHOR_NOW_MS = Date.parse('2026-12-17T04:30:00.000Z')

export function isPaymentGatewayLiveConfigured(env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}): boolean {
  const liveEnabled = env.PAYMENT_GATEWAY_LIVE_ENABLED?.trim().toLowerCase() === 'true'
  const merchantId = env.PAYMENT_GATEWAY_MERCHANT_ID?.trim() ?? ''
  return liveEnabled && merchantId.length > 0
}

export function createSandboxChargebackSnapshot(options?: {
  readonly currentRole?: string
  readonly sandboxMode?: boolean
  readonly nowMs?: number
}): ChargebackCasesSnapshot {
  const role = options?.currentRole ?? 'OPS_RISK'
  const sandboxMode = options?.sandboxMode ?? true
  const nowMs = options?.nowMs ?? DEFAULT_ANCHOR_NOW_MS

  const createdAlphaUtc8 = formatMalaysiaDateTime(nowMs - 6 * 3_600_000)
  const deadlineAlphaMs = nowMs + 72 * 3_600_000

  const createdBravoUtc8 = formatMalaysiaDateTime(nowMs - 12 * 3_600_000)
  const deadlineBravoMs = nowMs + 48 * 3_600_000

  const createdCharlieUtc8 = formatMalaysiaDateTime(nowMs - 96 * 3_600_000)
  const deadlineCharlieMs = nowMs - 24 * 3_600_000

  const caseAlpha: ChargebackCaseRecord = {
    rawCaseId: SEED_CASE_UUID_ALPHA,
    safeKey: toDomSafeKey(SEED_CASE_UUID_ALPHA),
    shortRef: toShortEntityRef(SEED_CASE_UUID_ALPHA, 'CBC'),
    disputeId: 'dp_cbk_20261217_alpha',
    rawTenantId: SEED_TENANT_UUID_ALPHA,
    tenantShortRef: toShortEntityRef(SEED_TENANT_UUID_ALPHA, 'TNT'),
    tenantName: 'Klang Precision Fasteners Sdn Bhd',
    channelCode: 'STRIPE_CROSSBORDER_MY',
    reasonCode: 'PRODUCT_NOT_RECEIVED',
    currency: 'USD',
    amountMinor: 128_500n,
    evidenceDeadlineMs: deadlineAlphaMs,
    evidenceDeadlineUtc8: formatMalaysiaDateTime(deadlineAlphaMs),
    status: 'EVIDENCE_INCOMPLETE',
    evidenceChecklist: [
      {
        evidenceType: 'proforma_invoice',
        status: 'READY',
        documentRef: 'PI-KPF-202612-8801',
        summary: 'Signed B2B proforma invoice matching order USD 1,285.00',
        updatedAtUtc8: createdAlphaUtc8,
      },
      {
        evidenceType: 'communication_log',
        status: 'READY',
        documentRef: 'CHAT-EXP-202612-4412',
        summary: 'Buyer confirmed shipment dispatch schedule and customs terms',
        updatedAtUtc8: createdAlphaUtc8,
      },
      {
        evidenceType: 'delivery_receipt',
        status: 'MISSING',
        documentRef: null,
        summary: null,
        updatedAtUtc8: null,
      },
    ],
    deduplicatedCallbackCount: 0,
    callbackTimeline: [
      {
        callbackRef: 'CBK-20261217-0001',
        externalEventId: 'evt_cbk_alpha_init_01',
        disputeId: 'dp_cbk_20261217_alpha',
        kind: 'INITIAL_INGESTED',
        receivedAtUtc8: createdAlphaUtc8,
        sandboxMode,
        note: 'CASE_OPENED',
      },
    ],
    payoutRestrictionStatus: 'RESTRICTED',
    restoredDailyCapMinor: null,
    pendingPayoutReview: null,
    institutionCaseRef: null,
    createdAtUtc8: createdAlphaUtc8,
    updatedAtUtc8: createdAlphaUtc8,
  }

  const caseBravo: ChargebackCaseRecord = {
    rawCaseId: SEED_CASE_UUID_BRAVO,
    safeKey: toDomSafeKey(SEED_CASE_UUID_BRAVO),
    shortRef: toShortEntityRef(SEED_CASE_UUID_BRAVO, 'CBC'),
    disputeId: 'dp_cbk_20261217_bravo',
    rawTenantId: SEED_TENANT_UUID_BRAVO,
    tenantShortRef: toShortEntityRef(SEED_TENANT_UUID_BRAVO, 'TNT'),
    tenantName: 'Penang Marine Hydraulics Manufacturing',
    channelCode: 'ADYEN_MY_ACQUIRING',
    reasonCode: 'MERCHANDISE_QUALITY_DISPUTE',
    currency: 'MYR',
    amountMinor: 462_080n,
    evidenceDeadlineMs: deadlineBravoMs,
    evidenceDeadlineUtc8: formatMalaysiaDateTime(deadlineBravoMs),
    status: 'EVIDENCE_READY',
    evidenceChecklist: [
      {
        evidenceType: 'proforma_invoice',
        status: 'READY',
        documentRef: 'PI-PMH-202612-3102',
        summary: 'Proforma invoice and packing specification signed by buyer',
        updatedAtUtc8: createdBravoUtc8,
      },
      {
        evidenceType: 'communication_log',
        status: 'READY',
        documentRef: 'EMAIL-PMH-202612-3199',
        summary: 'Pre-shipment inspection approval log acknowledged by buyer engineer',
        updatedAtUtc8: createdBravoUtc8,
      },
      {
        evidenceType: 'delivery_receipt',
        status: 'READY',
        documentRef: 'MAERSK-POD-202612-7740',
        summary: 'Port warehouse stamped proof of delivery with consignee signature',
        updatedAtUtc8: createdBravoUtc8,
      },
    ],
    deduplicatedCallbackCount: 0,
    callbackTimeline: [
      {
        callbackRef: 'CBK-20261217-0002',
        externalEventId: 'evt_cbk_bravo_init_01',
        disputeId: 'dp_cbk_20261217_bravo',
        kind: 'INITIAL_INGESTED',
        receivedAtUtc8: createdBravoUtc8,
        sandboxMode,
        note: 'CASE_OPENED',
      },
    ],
    payoutRestrictionStatus: 'RESTRICTED',
    restoredDailyCapMinor: null,
    pendingPayoutReview: {
      reviewRef: 'REV-20261217-0091',
      auditRef: 'AUD-20261217-0091',
      decision: 'CONDITIONAL_RESTORE_CAP',
      capAmountMinor: 200_000n,
      initiatorStaffId: SEED_PEER_STAFF_UUID,
      initiatorShortRef: toShortEntityRef(SEED_PEER_STAFF_UUID, 'STF'),
      reason: 'Full reserve deposited and signed delivery receipt verified; proposing MYR 2,000.00 daily cap restoration.',
      requestedAtUtc8: createdBravoUtc8,
    },
    institutionCaseRef: null,
    createdAtUtc8: createdBravoUtc8,
    updatedAtUtc8: createdBravoUtc8,
  }

  const caseCharlie: ChargebackCaseRecord = {
    rawCaseId: SEED_CASE_UUID_CHARLIE,
    safeKey: toDomSafeKey(SEED_CASE_UUID_CHARLIE),
    shortRef: toShortEntityRef(SEED_CASE_UUID_CHARLIE, 'CBC'),
    disputeId: 'dp_cbk_20261210_charlie',
    rawTenantId: SEED_TENANT_UUID_CHARLIE,
    tenantShortRef: toShortEntityRef(SEED_TENANT_UUID_CHARLIE, 'TNT'),
    tenantName: 'Johor Optical Instruments Export',
    channelCode: 'STRIPE_CROSSBORDER_MY',
    reasonCode: 'UNRECOGNIZED_COMMERCIAL_CHARGE',
    currency: 'USD',
    amountMinor: 89_000n,
    evidenceDeadlineMs: deadlineCharlieMs,
    evidenceDeadlineUtc8: formatMalaysiaDateTime(deadlineCharlieMs),
    status: 'EVIDENCE_INCOMPLETE',
    evidenceChecklist: [
      {
        evidenceType: 'proforma_invoice',
        status: 'READY',
        documentRef: 'PI-JOI-202612-1044',
        summary: 'Export proforma invoice attached at order creation',
        updatedAtUtc8: createdCharlieUtc8,
      },
      {
        evidenceType: 'communication_log',
        status: 'MISSING',
        documentRef: null,
        summary: null,
        updatedAtUtc8: null,
      },
      {
        evidenceType: 'delivery_receipt',
        status: 'MISSING',
        documentRef: null,
        summary: null,
        updatedAtUtc8: null,
      },
    ],
    deduplicatedCallbackCount: 0,
    callbackTimeline: [
      {
        callbackRef: 'CBK-20261213-0003',
        externalEventId: 'evt_cbk_charlie_init_01',
        disputeId: 'dp_cbk_20261210_charlie',
        kind: 'INITIAL_INGESTED',
        receivedAtUtc8: createdCharlieUtc8,
        sandboxMode,
        note: 'CASE_OPENED',
      },
    ],
    payoutRestrictionStatus: 'RESTRICTED',
    restoredDailyCapMinor: null,
    pendingPayoutReview: null,
    institutionCaseRef: null,
    createdAtUtc8: createdCharlieUtc8,
    updatedAtUtc8: createdCharlieUtc8,
  }

  const initialReceipt: ChargebackActionReceipt = {
    receiptRef: 'RCP-20261217-0001',
    auditRef: 'AUD-20261217-0001',
    caseSafeKey: caseAlpha.safeKey,
    caseShortRef: caseAlpha.shortRef,
    disputeId: caseAlpha.disputeId,
    tenantShortRef: caseAlpha.tenantShortRef,
    tenantName: caseAlpha.tenantName,
    receiptKind: 'PAYOUT_RESTRICTION_REVIEWED',
    sandboxMode,
    currency: caseAlpha.currency,
    amountDisplay: formatMinorCurrencyAmount(caseAlpha.amountMinor, caseAlpha.currency),
    outcomeCode: 'RESTRICTED',
    operatorShortRef: toShortEntityRef(SEED_PEER_STAFF_UUID, 'STF'),
    reviewerShortRef: 'STF-SYSTEM',
    createdAtUtc8: createdAlphaUtc8,
  }

  return {
    canWrite: canRoleMutateChargebackCases(role),
    sandboxMode,
    cases: [caseAlpha, caseBravo, caseCharlie],
    receipts: [initialReceipt],
  }
}

export function buildSandboxDuplicateWebhookEvent(
  targetCase: ChargebackCaseRecord,
  seq: number,
  nowMs: number,
): {
  readonly disputeId: string
  readonly externalEventId: string
  readonly rawTenantId: string
  readonly tenantName: string
  readonly channelCode: string
  readonly reasonCode: string
  readonly currency: ChargebackCurrency
  readonly amountMinor: bigint
  readonly evidenceDeadlineMs: number
  readonly nowMs: number
} {
  return {
    disputeId: targetCase.disputeId,
    externalEventId: `evt_sandbox_retry_${targetCase.disputeId}_${seq}`,
    rawTenantId: targetCase.rawTenantId,
    tenantName: targetCase.tenantName,
    channelCode: targetCase.channelCode,
    reasonCode: targetCase.reasonCode,
    currency: targetCase.currency,
    amountMinor: targetCase.amountMinor,
    evidenceDeadlineMs: targetCase.evidenceDeadlineMs,
    nowMs,
  }
}
