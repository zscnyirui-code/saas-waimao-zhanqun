// UI-DX-13 / ADM-QUOTE-PRICE-SOURCE-GUARD：报价价格来源守卫、企业贸易条款档案解析与发送前校验纯逻辑（无 'use client'）。

export const INCOTERM_OPTIONS = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'] as const
export type IncotermCode = (typeof INCOTERM_OPTIONS)[number]

export const CURRENCY_OPTIONS = ['USD', 'EUR', 'CNY', 'GBP', 'JPY', 'MYR', 'SGD', 'AUD', 'CAD', 'AED'] as const

export const POSITIVE_DECIMAL_RE = /^(?:[1-9][0-9]{0,10}|0)(?:\.[0-9]{1,3})?$/
export const NON_NEG_INT_TEXT_RE = /^(0|[1-9][0-9]{0,14})$/
const ISO_CURRENCY_RE = /^[A-Z]{3}$/

export type QuotePriceSourceMode = 'approved_catalog' | 'blank_draft'

export interface QuoteDraftLineInput {
  readonly description: string
  readonly quantity: string
  readonly unit: string
  readonly unitPriceMinor: string
  readonly priceSourceMode: QuotePriceSourceMode
}

export interface QuoteTermsFormValues {
  readonly currency: string
  readonly incoterm: string
  readonly incotermPlace: string
  readonly paymentTerms: string
  readonly leadTime: string
  readonly validUntil: string
}

export interface CompanyTradeTermsDefaults {
  readonly incoterm: IncotermCode | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly hasAnyArchive: boolean
}

export type LineUnitPriceResult = { readonly ok: true; readonly value: string | null } | { readonly ok: false; readonly reason: 'invalid_price' }

export type QuoteValidationField = 'description' | 'quantity' | 'unitPriceMinor' | 'currency' | 'incoterm'
export type QuoteValidationReason = 'missing_description' | 'invalid_quantity' | 'invalid_price' | 'invalid_currency' | 'invalid_incoterm'

export interface ValidatedQuoteLinePayload {
  readonly kind: 'ITEM'
  readonly description: string
  readonly quantity: string
  readonly unit: string
  readonly unitPriceMinor: string | null
}

export type QuoteDraftValidationResult =
  | {
      readonly ok: true
      readonly currency: string | null
      readonly incoterm: IncotermCode | null
      readonly incotermPlace: string | null
      readonly paymentTerms: string | null
      readonly leadTime: string | null
      readonly lines: readonly ValidatedQuoteLinePayload[]
      readonly hasPendingUnitPrice: boolean
    }
  | {
      readonly ok: false
      readonly field: QuoteValidationField
      readonly reason: QuoteValidationReason
    }

function isIncotermCode(value: unknown): value is IncotermCode {
  return typeof value === 'string' && (INCOTERM_OPTIONS as readonly string[]).includes(value)
}

function readStringList(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
}

export function parseCompanyTradeTermsDefaults(tradeTermsPayload: unknown, incotermsPayload: unknown): CompanyTradeTermsDefaults {
  const incotermsObj = incotermsPayload && typeof incotermsPayload === 'object' ? (incotermsPayload as Record<string, unknown>) : null
  const incotermListFromEndpoint = Array.isArray(incotermsObj?.incoterms) ? incotermsObj.incoterms : []

  const tradeWrapper = tradeTermsPayload && typeof tradeTermsPayload === 'object' ? (tradeTermsPayload as Record<string, unknown>) : null
  const tradeTerms = tradeWrapper?.tradeTerms && typeof tradeWrapper.tradeTerms === 'object' ? (tradeWrapper.tradeTerms as Record<string, unknown>) : null

  const incotermListFromProfile = Array.isArray(tradeTerms?.incoterms) ? tradeTerms.incoterms : []
  const incoterm = incotermListFromEndpoint.find(isIncotermCode) ?? incotermListFromProfile.find(isIncotermCode) ?? null

  const ports = readStringList(tradeTerms?.ports)
  const incotermPlace = ports[0] ?? null

  const paymentMethods = readStringList(tradeTerms?.payment_methods)
  const paymentTerms = paymentMethods.length > 0 ? paymentMethods.join(', ') : null

  return {
    incoterm,
    incotermPlace,
    paymentTerms,
    hasAnyArchive: incoterm !== null || incotermPlace !== null || paymentTerms !== null,
  }
}

export function resolveLineUnitPriceMinor(line: QuoteDraftLineInput): LineUnitPriceResult {
  if (line.priceSourceMode === 'blank_draft') {
    return { ok: true, value: null }
  }
  const trimmed = line.unitPriceMinor.trim()
  if (!trimmed) {
    return { ok: true, value: null }
  }
  if (!NON_NEG_INT_TEXT_RE.test(trimmed)) {
    return { ok: false, reason: 'invalid_price' }
  }
  return { ok: true, value: trimmed }
}

export function validateQuoteDraftSubmission(terms: QuoteTermsFormValues, lines: readonly QuoteDraftLineInput[]): QuoteDraftValidationResult {
  const currencyRaw = terms.currency.trim().toUpperCase()
  if (currencyRaw && !ISO_CURRENCY_RE.test(currencyRaw)) {
    return { ok: false, field: 'currency', reason: 'invalid_currency' }
  }

  const incotermRaw = terms.incoterm.trim().toUpperCase()
  if (incotermRaw && !isIncotermCode(incotermRaw)) {
    return { ok: false, field: 'incoterm', reason: 'invalid_incoterm' }
  }

  const validatedLines: ValidatedQuoteLinePayload[] = []
  let hasPendingUnitPrice = false

  for (const line of lines) {
    const desc = line.description.trim()
    if (!desc) {
      return { ok: false, field: 'description', reason: 'missing_description' }
    }
    const qty = line.quantity.trim()
    if (!qty || !POSITIVE_DECIMAL_RE.test(qty) || Number(qty) <= 0) {
      return { ok: false, field: 'quantity', reason: 'invalid_quantity' }
    }
    const priceRes = resolveLineUnitPriceMinor(line)
    if (!priceRes.ok) {
      return { ok: false, field: 'unitPriceMinor', reason: 'invalid_price' }
    }
    if (priceRes.value === null) {
      hasPendingUnitPrice = true
    }
    validatedLines.push({
      kind: 'ITEM',
      description: desc,
      quantity: qty,
      unit: line.unit.trim() || 'pcs',
      unitPriceMinor: priceRes.value,
    })
  }

  return {
    ok: true,
    currency: currencyRaw || null,
    incoterm: incotermRaw ? (incotermRaw as IncotermCode) : null,
    incotermPlace: terms.incotermPlace.trim() || null,
    paymentTerms: terms.paymentTerms.trim() || null,
    leadTime: terms.leadTime.trim() || null,
    lines: validatedLines,
    hasPendingUnitPrice,
  }
}

export type QuoteSendBlocker = 'forbidden' | 'not_draft' | 'missing_unit_price' | 'unsaved_changes'

export function evaluateQuoteSendReadiness({
  hasActiveDraft,
  savedHasPendingPrice,
  currentLinePricePending,
  hasUnsavedChanges,
  permissionDenied,
}: {
  readonly hasActiveDraft: boolean
  readonly savedHasPendingPrice: boolean
  readonly currentLinePricePending: boolean
  readonly hasUnsavedChanges: boolean
  readonly permissionDenied: boolean
}): { readonly canSend: boolean; readonly blockers: readonly QuoteSendBlocker[] } {
  const blockers: QuoteSendBlocker[] = []
  if (permissionDenied) blockers.push('forbidden')
  if (!hasActiveDraft) blockers.push('not_draft')
  if (savedHasPendingPrice || currentLinePricePending) blockers.push('missing_unit_price')
  if (hasActiveDraft && hasUnsavedChanges) blockers.push('unsaved_changes')
  return { canSend: blockers.length === 0, blockers }
}
