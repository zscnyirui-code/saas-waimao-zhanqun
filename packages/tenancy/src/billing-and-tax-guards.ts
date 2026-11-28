// PKG-35 内部模块：A5-04 公开价目表提前 30 天涨价硬守卫、A5-07 自动充值阈值/月上限/连续失败退回手动与 A5-19 MY/US 正式税务电子发票。

import { AppError, type AuditSink, isWalletCurrency, mulDiv, safeInt, type WalletCurrency } from '@platform/core'
import type { AutoTopupConfig, FormalRechargeInvoice, PriceSheetVersion } from './security-and-billing-pro.ts'

const PRICE_HIKE_MIN_NOTICE_MS = 30 * 24 * 3_600_000
const MAX_CONSECUTIVE_CARD_FAILURES = 2
const MY_SST_RATE_BPS = 800
const MY_ISSUER_LEGAL_NAME = 'Apex Trade Cloud Malaysia Sdn. Bhd.'
const MY_ISSUER_SST_REG_NO = 'SST-W10-2601-32000001'
const MY_ISSUER_TIN = 'C25849102030'
const US_ISSUER_LEGAL_NAME = 'Apex Trade Cloud Inc.'
const US_ISSUER_TAX_REG_NO = 'EIN-98-1402580'

interface StoredPriceSheet {
  readonly seq: number
  readonly publishedMs: number
  readonly effectiveMs: number
  readonly snapshot: PriceSheetVersion
}

interface MutableAutoTopupState {
  config: AutoTopupConfig
  consecutiveFailures: number
  monthlyUsedByYm: Map<string, number>
}

function requireText(val: string, field: string): string {
  if (typeof val !== 'string' || val.trim() === '') {
    throw new AppError('invalid_input', `${field} must be a non-empty string`)
  }
  return val.trim()
}

function parseIsoTimestamp(iso: string, field: string): number {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) {
    throw new AppError('invalid_input', `${field} must be a valid ISO-8601 timestamp`)
  }
  return ms
}

export function createBillingAndTaxGuardHandlers(deps: { readonly nowFn: () => Date; readonly audit?: AuditSink }) {
  const priceSheets: StoredPriceSheet[] = []
  let priceSheetSeq = 0
  const autoTopupByTenant = new Map<string, MutableAutoTopupState>()
  let invoiceSeq = 0

  function selectActiveSheetAtMs(atMs: number): StoredPriceSheet | null {
    let chosen: StoredPriceSheet | null = null
    for (const entry of priceSheets) {
      if (entry.effectiveMs > atMs) continue
      if (
        !chosen ||
        entry.effectiveMs > chosen.effectiveMs ||
        (entry.effectiveMs === chosen.effectiveMs && entry.publishedMs > chosen.publishedMs) ||
        (entry.effectiveMs === chosen.effectiveMs && entry.publishedMs === chosen.publishedMs && entry.seq > chosen.seq)
      ) {
        chosen = entry
      }
    }
    return chosen
  }

  return {
    publishPriceSheetVersion(input: {
      readonly versionId: string
      readonly publishedAtIso: string
      readonly effectiveFromIso: string
      readonly ratesMicrosUsd: Readonly<Record<string, number>>
    }): PriceSheetVersion {
      const versionId = requireText(input.versionId, 'versionId')
      if (priceSheets.some((p) => p.snapshot.versionId === versionId)) {
        throw new AppError('conflict', `price sheet version ${versionId} already exists`)
      }

      const publishedMs = parseIsoTimestamp(input.publishedAtIso, 'publishedAtIso')
      const effectiveMs = parseIsoTimestamp(input.effectiveFromIso, 'effectiveFromIso')
      if (effectiveMs < publishedMs) {
        throw new AppError('invalid_input', 'effectiveFromIso must not be earlier than publishedAtIso')
      }

      const normalizedRates: Record<string, number> = {}
      for (const [metricKey, rawRate] of Object.entries(input.ratesMicrosUsd)) {
        const rate = safeInt(rawRate, `rate:${metricKey}`)
        if (rate < 0) {
          throw new AppError('invalid_input', `rate for ${metricKey} must be non-negative`)
        }
        normalizedRates[metricKey] = rate
      }

      const baseline = selectActiveSheetAtMs(effectiveMs) ?? priceSheets[priceSheets.length - 1] ?? null
      if (baseline) {
        let hasPriceIncrease = false
        for (const [metricKey, nextRate] of Object.entries(normalizedRates)) {
          const prevRate = baseline.snapshot.ratesMicrosUsd[metricKey]
          if (prevRate !== undefined && nextRate > prevRate) {
            hasPriceIncrease = true
            break
          }
        }
        if (hasPriceIncrease && effectiveMs - publishedMs < PRICE_HIKE_MIN_NOTICE_MS) {
          throw new AppError('precondition_failed', 'price increases require at least 30 days advance notice before taking effect')
        }
      }

      const snapshot: PriceSheetVersion = Object.freeze({
        versionId,
        publishedAtIso: new Date(publishedMs).toISOString(),
        effectiveFromIso: new Date(effectiveMs).toISOString(),
        ratesMicrosUsd: Object.freeze(normalizedRates),
      })

      priceSheetSeq += 1
      priceSheets.push({
        seq: priceSheetSeq,
        publishedMs,
        effectiveMs,
        snapshot,
      })

      return snapshot
    },

    getActivePriceSheet(atIso: string): PriceSheetVersion | null {
      const atMs = parseIsoTimestamp(atIso, 'atIso')
      return selectActiveSheetAtMs(atMs)?.snapshot ?? null
    },

    configureAutoTopup(config: AutoTopupConfig): void {
      const tenantId = requireText(config.tenantId, 'tenantId')
      if (!isWalletCurrency(config.currency)) {
        throw new AppError('invalid_input', `unsupported wallet currency: ${String(config.currency)}`)
      }
      const triggerBelowMicros = safeInt(config.triggerBelowMicros, 'triggerBelowMicros')
      const topupAmountMinor = safeInt(config.topupAmountMinor, 'topupAmountMinor')
      const maxAutoTopupsPerMonth = safeInt(config.maxAutoTopupsPerMonth, 'maxAutoTopupsPerMonth')
      if (triggerBelowMicros < 0 || topupAmountMinor <= 0 || maxAutoTopupsPerMonth < 0) {
        throw new AppError('invalid_input', 'invalid auto-topup numeric thresholds')
      }

      const existing = autoTopupByTenant.get(tenantId)
      autoTopupByTenant.set(tenantId, {
        config: Object.freeze({
          tenantId,
          enabled: Boolean(config.enabled),
          triggerBelowMicros,
          topupAmountMinor,
          currency: config.currency,
          maxAutoTopupsPerMonth,
        }),
        consecutiveFailures: 0,
        monthlyUsedByYm: existing ? existing.monthlyUsedByYm : new Map<string, number>(),
      })
    },

    async evaluateAndRunAutoTopup(input: {
      readonly tenantId: string
      readonly currentAvailableMicros: number
      readonly chargeCardFn: (amountMinor: number, currency: WalletCurrency) => Promise<{ readonly succeeded: boolean }>
    }): Promise<{
      readonly triggered: boolean
      readonly charged: boolean
      readonly autoDisabledToManual: boolean
      readonly monthlyUsedCount: number
    }> {
      const tenantId = requireText(input.tenantId, 'tenantId')
      const availableMicros = safeInt(input.currentAvailableMicros, 'currentAvailableMicros')
      const state = autoTopupByTenant.get(tenantId)
      const currentYm = deps.nowFn().toISOString().slice(0, 7)
      const usedCount = state?.monthlyUsedByYm.get(currentYm) ?? 0

      if (!state?.config.enabled) {
        return {
          triggered: false,
          charged: false,
          autoDisabledToManual: false,
          monthlyUsedCount: usedCount,
        }
      }

      if (availableMicros >= state.config.triggerBelowMicros) {
        return {
          triggered: false,
          charged: false,
          autoDisabledToManual: false,
          monthlyUsedCount: usedCount,
        }
      }

      if (usedCount >= state.config.maxAutoTopupsPerMonth) {
        return {
          triggered: false,
          charged: false,
          autoDisabledToManual: false,
          monthlyUsedCount: usedCount,
        }
      }

      let chargeSucceeded = false
      try {
        const res = await input.chargeCardFn(state.config.topupAmountMinor, state.config.currency)
        chargeSucceeded = Boolean(res.succeeded)
      } catch {
        chargeSucceeded = false
      }

      if (chargeSucceeded) {
        state.consecutiveFailures = 0
        const nextUsed = usedCount + 1
        state.monthlyUsedByYm.set(currentYm, nextUsed)
        return {
          triggered: true,
          charged: true,
          autoDisabledToManual: false,
          monthlyUsedCount: nextUsed,
        }
      }

      state.consecutiveFailures += 1
      let autoDisabledToManual = false
      if (state.consecutiveFailures >= MAX_CONSECUTIVE_CARD_FAILURES) {
        state.config = Object.freeze({
          ...state.config,
          enabled: false,
        })
        autoDisabledToManual = true
        if (deps.audit) {
          await deps.audit.record({
            tenantId,
            actor: { type: 'SYSTEM', id: null },
            action: 'billing.auto_topup_disabled_on_failures',
            targetType: 'wallet_auto_topup',
            targetId: tenantId,
            metadata: { consecutiveFailures: state.consecutiveFailures },
          })
        }
      }

      return {
        triggered: true,
        charged: false,
        autoDisabledToManual,
        monthlyUsedCount: usedCount,
      }
    },

    issueFormalRechargeInvoice(input: {
      readonly tenantId: string
      readonly billingEntity: 'MY_SDN_BHD' | 'US_INC'
      readonly buyerLegalName: string
      readonly buyerCountry: string
      readonly buyerTaxId?: string | null
      readonly currency: WalletCurrency
      readonly paidTotalMinor: number
    }): FormalRechargeInvoice {
      const tenantId = requireText(input.tenantId, 'tenantId')
      const buyerLegalName = requireText(input.buyerLegalName, 'buyerLegalName')
      const buyerCountry = requireText(input.buyerCountry, 'buyerCountry').toUpperCase()
      if (!isWalletCurrency(input.currency)) {
        throw new AppError('invalid_input', `unsupported wallet currency: ${String(input.currency)}`)
      }
      const totalMinor = safeInt(input.paidTotalMinor, 'paidTotalMinor')
      if (totalMinor <= 0) {
        throw new AppError('invalid_input', 'paidTotalMinor must be a positive integer')
      }

      invoiceSeq += 1
      const nowDate = deps.nowFn()
      const issuedAtIso = nowDate.toISOString()
      const compactDate = issuedAtIso.slice(0, 10).replace(/-/g, '')
      const buyerTaxId = input.buyerTaxId && input.buyerTaxId.trim() !== '' ? input.buyerTaxId.trim() : null

      if (input.billingEntity === 'MY_SDN_BHD') {
        const invoiceNumber = `INV-MY-${compactDate}-${String(invoiceSeq).padStart(6, '0')}`
        const taxRateBps = MY_SST_RATE_BPS
        const subtotalMinor = mulDiv(totalMinor, 10_000, 10_000 + taxRateBps, 'half_up')
        const taxMinor = safeInt(totalMinor - subtotalMinor, 'taxMinor')

        const myInvoisStructuredPayload: Readonly<Record<string, unknown>> = Object.freeze({
          schemaVersion: 'LHDN-MyInvois-1.1',
          documentTypeCode: '01',
          invoiceNumber,
          issuedAtIso,
          supplier: Object.freeze({
            legalName: MY_ISSUER_LEGAL_NAME,
            tin: MY_ISSUER_TIN,
            sstRegNo: MY_ISSUER_SST_REG_NO,
            countryCode: 'MY',
          }),
          buyer: Object.freeze({
            legalName: buyerLegalName,
            taxId: buyerTaxId ?? 'EI00000000010',
            countryCode: buyerCountry,
          }),
          currencyCode: input.currency,
          amountsMinor: Object.freeze({
            subtotalMinor,
            sstRateBps: taxRateBps,
            sstTaxMinor: taxMinor,
            totalPayableMinor: totalMinor,
          }),
        })

        return Object.freeze({
          invoiceNumber,
          tenantId,
          billingEntity: 'MY_SDN_BHD',
          legalIssuerName: MY_ISSUER_LEGAL_NAME,
          issuerTaxRegNo: MY_ISSUER_SST_REG_NO,
          buyerLegalName,
          buyerTaxId,
          currency: input.currency,
          subtotalMinor,
          taxRateBps,
          taxMinor,
          totalMinor,
          myInvoisStructuredPayload,
          issuedAtIso,
        })
      }

      const invoiceNumber = `INV-US-${compactDate}-${String(invoiceSeq).padStart(6, '0')}`
      const taxRateBps = 0
      const subtotalMinor = totalMinor
      const taxMinor = 0

      return Object.freeze({
        invoiceNumber,
        tenantId,
        billingEntity: 'US_INC',
        legalIssuerName: US_ISSUER_LEGAL_NAME,
        issuerTaxRegNo: US_ISSUER_TAX_REG_NO,
        buyerLegalName,
        buyerTaxId,
        currency: input.currency,
        subtotalMinor,
        taxRateBps,
        taxMinor,
        totalMinor,
        myInvoisStructuredPayload: null,
        issuedAtIso,
      })
    },
  }
}
