'use client'

import { useCallback, useEffect, useState } from 'react'
import { type BillingDocumentRecordInput, normalizeBillingDocument, type ValidatedBillingTaxProfile } from './wallet-billing-model'
import { WalletBillingWorkbench, type WalletBillingWorkbenchProps } from './wallet-billing-workbench'

const SUPPORTED_DISPUTE_CURRENCIES = new Set(['USD', 'MYR', 'SGD', 'VND', 'CNY'])

// The same record /wallet/budget-invoice edits
async function saveTaxProfile(profile: ValidatedBillingTaxProfile): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (typeof window !== 'undefined' && window.location?.origin) {
    headers.origin = window.location.origin
  }
  const res = await fetch('/api/wallet/invoices/profile', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      legalName: profile.legalTitle,
      taxId: profile.taxId,
      registeredAddress: profile.addressPhone,
      billingEmail: profile.billingEmail,
    }),
  })
  if (!res.ok) throw new Error('tax profile not saved')
}

function billingCentsToMinor(amountCents: number, currency: string): number {
  const safeCents = Number.isFinite(amountCents) ? Math.max(0, Math.trunc(amountCents)) : 0
  return currency.toUpperCase() === 'VND' ? Math.round(safeCents / 100) : safeCents
}

export function BillingLiveWorkbench(props: WalletBillingWorkbenchProps) {
  const [liveStatements, setLiveStatements] = useState<readonly BillingDocumentRecordInput[]>(() => props.statements ?? [])

  useEffect(() => {
    setLiveStatements(props.statements ?? [])
  }, [props.statements])

  const submitDispute = useCallback(
    async (payload: { readonly targetShortRef: string; readonly period: string; readonly reason: string }) => {
      const cleanCurrency = (props.currency ?? 'USD').trim().toUpperCase()
      const resolvedCurrency = SUPPORTED_DISPUTE_CURRENCIES.has(cleanCurrency) ? cleanCurrency : 'USD'

      const matched = liveStatements.find((item) => normalizeBillingDocument(item).shortRef === payload.targetShortRef)
      const amountMinor = billingCentsToMinor(matched?.amountCents ?? 0, resolvedCurrency)

      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (typeof window !== 'undefined' && window.location?.origin) {
        headers.origin = window.location.origin
      }

      const res = await fetch('/api/wallet/disputes', {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify({
          chargeRef: payload.targetShortRef,
          amountMinor,
          currency: resolvedCurrency,
          category: 'STATEMENT_DISCREPANCY',
          detail: `[${payload.period}] ${payload.reason}`,
        }),
      })
      if (!res.ok) {
        throw new Error(`billing_dispute_failed:${res.status}`)
      }

      const json = (await res.json()) as {
        readonly disputeId?: unknown
        readonly submittedAt?: unknown
      }
      const inquiryRef = typeof json.disputeId === 'string' && json.disputeId.trim() ? json.disputeId.trim() : ''
      const submittedAt = typeof json.submittedAt === 'string' && json.submittedAt.trim() ? json.submittedAt.trim() : ''
      if (!inquiryRef || !submittedAt) {
        throw new Error('invalid_dispute_receipt')
      }

      setLiveStatements((prev) => prev.map((doc) => (normalizeBillingDocument(doc).shortRef === payload.targetShortRef ? { ...doc, status: 'DISPUTED' } : doc)))

      return {
        inquiryRef,
        submittedAt,
      }
    },
    [liveStatements, props.currency],
  )

  return <WalletBillingWorkbench {...props} statements={liveStatements} onSaveTaxProfile={saveTaxProfile} onSubmitDispute={submitDispute} serverProfile />
}
