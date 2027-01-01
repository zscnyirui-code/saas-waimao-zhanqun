import type { FactReader, WalletGate } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createCrmInquiriesService, type CrmInquiriesDeps, type InquirySubmissionInput } from '../src/index.ts'

const tenantId = 'r143-synthetic-merchant'
const buyerEmail = 'buyer@r143-fixture.invalid'

function setup(balance: number) {
  type Mail = NonNullable<ReturnType<CrmInquiriesDeps['mail']['listInboxForTenant']>[number]>
  const mails = new Map<string, Mail>()
  const debits: { readonly kind: 'charge' | 'settle'; readonly micros: number }[] = []
  const facts: FactReader = {
    async getMany() { return new Map() },
    async confirmedFor() { return [] },
  }
  const wallet: WalletGate = {
    async available() { return { availableMicros: balance, currency: 'USD' } },
    async hold({ estimateMicrosUsd, idempotencyKey }) {
      return { holdId: idempotencyKey, amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async release() {},
    async settle({ actualMicrosUsd }) {
      if (actualMicrosUsd > 0) debits.push({ kind: 'settle', micros: actualMicrosUsd })
    },
    async charge({ costMicrosUsd }) {
      if (costMicrosUsd > 0) debits.push({ kind: 'charge', micros: costMicrosUsd })
    },
  }
  const mail: CrmInquiriesDeps['mail'] = {
    systemCode: 'synthetic-mail',
    impl: 'sandbox',
    sandbox: true,
    async provisionTenant() { return { externalOrgId: 'local-only' } },
    async suspendTenant() {},
    async purgeTenantData() { return { deletedCount: 0, proofId: 'local-only' } },
    async hasAnyTenantData() { return false },
    async addSuppression() {},
    async sendMail(input) {
      const prior = mails.get(input.idempotencyKey)
      if (prior) return { messageId: prior.id, deduplicated: true, sandbox: true }
      const id = `fixture-mail-${mails.size + 1}`
      mails.set(input.idempotencyKey, { ...input, id, sandbox: true })
      return { messageId: id, deduplicated: false, sandbox: true }
    },
    listInboxForTenant(id) { return [...mails.values()].filter((m) => m.tenantId === id) },
  }
  return {
    crm: createCrmInquiriesService({
      mail,
      audit: { async record() {} },
      walletForTenant: (id) => {
        if (id !== tenantId) throw new Error('Unexpected tenant in synthetic wallet')
        return wallet
      },
      factsForTenant: () => facts,
      now: () => new Date('2026-12-12T12:00:00.000Z'),
    }),
    debits,
    mails,
  }
}

function inquiry(idempotencyKey: string): InquirySubmissionInput {
  return {
    tenantId,
    idempotencyKey,
    entryKind: 'QUOTE_FORM',
    buyerName: 'Synthetic Buyer',
    buyerEmail,
    companyName: 'Synthetic Buyer Company',
    message: 'Please quote 600 LED luminaires and confirm delivery lead time.',
    productIds: ['sample-luminaire'],
    requestedQuantity: 600,
    turnstileVerified: true,
    hasValidMxRecord: true,
    sourceIpForRateLimit: '192.0.2.10',
    resolvedCountryCode: 'DE',
  }
}

describe('R-143: inquiry selection and buyer acknowledgement do not settle a merchant charge', () => {
  it('keeps the selected paid route without any debit on new inquiry or exact replay', async () => {
    const { crm, debits, mails } = setup(500_000)
    const submission = inquiry('fixture-inquiry-first')
    const first = await crm.submitInquiry(submission)
    const replay = await crm.submitInquiry(submission)
    expect(first.inquiry.status).toBe('NEW')
    expect(first.notificationChannel).toBe('PAID_PUSH')
    expect(replay).toMatchObject({ deduplicated: true, inquiry: { id: first.inquiry.id }, notificationChannel: 'PAID_PUSH' })
    expect([...mails.values()].map((m) => m.to)).toEqual([buyerEmail])
    expect(debits).toEqual([])
  })

  it('also keeps the merchant uncharged after a second submission joins the same inquiry', async () => {
    const { crm, debits, mails } = setup(500_000)
    const first = await crm.submitInquiry(inquiry('fixture-merged-first'))
    const second = await crm.submitInquiry(inquiry('fixture-merged-second'))
    expect(second.inquiry).toMatchObject({ id: first.inquiry.id, mergedSubmissionCount: 2 })
    expect(second.notificationChannel).toBe('PAID_PUSH')
    expect([...mails.values()].map((m) => m.to)).toEqual([buyerEmail, buyerEmail])
    expect(debits).toEqual([])
  })

  it('leaves the free route uncharged as the negative control', async () => {
    const { crm, debits, mails } = setup(0)
    const result = await crm.submitInquiry(inquiry('fixture-free-email'))
    expect(result.notificationChannel).toBe('EMAIL_FREE')
    expect([...mails.values()].map((m) => m.to)).toEqual([buyerEmail])
    expect(debits).toEqual([])
  })
})
