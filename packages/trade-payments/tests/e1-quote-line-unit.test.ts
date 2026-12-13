// E1-01/07, 0610 quote_line.unit. Only inspect state via the production handlers' own in-memory store.
import { randomBytes, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AppError, type TenantContext } from '@platform/core'
import { expect, it } from 'vitest'
import type { QuoteLineItem } from '../src/index.ts'
import { createPayoutAndQuotesHandlers } from '../src/payout-and-quotes.ts'
import { createTradePaymentsStore } from '../src/store.ts'

const owner: TenantContext = {
  tenantId: randomUUID(),
  userId: 'synthetic-owner',
  membershipId: 'test-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'sample-request',
  ip: null,
  country: 'GB',
}
const item = { sku: 'A', description: 'Free sample', quantity: 3, unitPriceMinor: 0 }
const other = { ...item, sku: 'B', sourceFactId: 'packing-reference' }
const limit = '箱'.repeat(29) + '📦'
const edge = { ...other, unit: '\u3000' + limit + '  ' }
const legacy = { ...item, sku: 'C', sourceFactId: null }
const empty = { ...item, sku: 'D', unit: null }

async function fixture() {
  const actions: string[] = []
  const store = createTradePaymentsStore({
    get paymentAdapter(): never {
      throw new Error('This is a draft-only fixture')
    },
    now: () => new Date('2031-04-05T10:00:00Z'),
    signingSecret: randomBytes(32).toString('hex'),
    audit: {
      async record(e) {
        if (e.targetType === 'quote') actions.push(e.action)
      },
    },
  })
  const service = createPayoutAndQuotesHandlers(store)
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Synthetic vendor',
    maskedAccountDisplay: 'NOT-AN-ACCOUNT',
    ownerConsented: true,
    stepUpVerified: true,
  })
  const draft = (lines: readonly QuoteLineItem[], ctx = owner) =>
    service.createQuoteDraft(ctx, {
      inquiryId: 'packing-inquiry',
      currency: 'USD',
      incoterm: 'FOB',
      validUntilIso: '2031-04-12T10:00:00Z',
      payoutAccountId: account.id,
      lines,
    })
  return { draft, revise: service.reviseQuote, quotes: store.quotesById, actions }
}

async function outcome(result: Promise<unknown>) {
  try {
    await result
    return 'accepted'
  } catch (error) {
    if (error instanceof AppError) return error.code
    throw error
  }
}

it('retains authorization, integer quantities and integer minor-unit rules', async () => {
  const { draft, revise, actions, quotes } = await fixture()
  const viewer = { ...owner, role: 'VIEWER' } as const
  expect(await outcome(draft([edge], viewer))).toBe('forbidden')
  const initial = await draft([legacy])
  expect(initial.lines).toStrictEqual([legacy])
  expect(await outcome(revise(viewer, initial.id, [edge]))).toBe('forbidden')
  for (const change of [{ quantity: 0 }, { quantity: 1.5 }, { unitPriceMinor: -1 }, { unitPriceMinor: 0.5 }]) {
    const line = { ...edge, ...change }
    expect(await outcome(draft([line]))).toBe('validation_failed')
    expect(await outcome(revise(owner, initial.id, [line]))).toBe('validation_failed')
  }
  expect(actions).toStrictEqual(['quote.created'])
  expect(isDeepStrictEqual(quotes.get(initial.id), initial)).toBe(true)
})

it('stores trimmed 1..30 code points per line and keeps v1 independent after reordering v2', async () => {
  const { draft, revise, actions, quotes } = await fixture()
  const one = { ...item, unit: ' 件 ' }
  const rows = [one, edge, legacy, empty]
  const v2rows = [{ ...other, unit: ' twin  packs ' }, empty, { ...item, unit: '\t' + limit + '\n' }, legacy]
  const before = structuredClone([rows, v2rows])
  const first = await draft(rows)
  const next = await revise(owner, first.id, v2rows)
  expect([rows, v2rows]).toStrictEqual(before)
  expect(next.id).not.toBe(first.id)
  expect([first.quoteNumber, next.quoteNumber, first.version, next.version]).toStrictEqual(['QT-2031-0001', 'QT-2031-0001', 1, 2])
  expect([first.totalAmountMinor, next.totalAmountMinor, next.status, next.approvedByUserId]).toStrictEqual([0, 0, 'DRAFT', null])
  expect(actions).toStrictEqual(['quote.created', 'quote.revised'])
  expect(isDeepStrictEqual(quotes.get(first.id), { ...first, status: 'SUPERSEDED' })).toBe(true)
  expect(isDeepStrictEqual(quotes.get(next.id), next)).toBe(true)
  expect([first.lines, next.lines]).toStrictEqual([
    [{ ...item, unit: '件' }, { ...other, unit: limit }, legacy, empty],
    [{ ...other, unit: 'twin  packs' }, empty, { ...item, unit: limit }, legacy],
  ])
})

it.each([{ unit: '' }, { unit: ' \t\u3000 ' }, { unit: ' ' + limit + '件 ' }])(
  'invalid late unit "$unit" leaves numbering, audit and the previous version intact',
  async ({ unit }) => {
    const { draft, revise, actions, quotes } = await fixture()
    const bad = [item, { ...other, unit }]
    const creation = await outcome(draft(bad))
    const initial = await draft([legacy])
    const revision = await outcome(revise(owner, initial.id, bad))
    expect({
      creation,
      revision,
      number: initial.quoteNumber,
      actions,
      count: quotes.size,
      intact: isDeepStrictEqual(quotes.get(initial.id), initial),
    }).toStrictEqual({
      creation: 'validation_failed',
      revision: 'validation_failed',
      number: 'QT-2031-0001',
      actions: ['quote.created'],
      count: 1,
      intact: true,
    })
    const retry = await revise(owner, initial.id, [edge])
    expect([retry.quoteNumber, retry.version, retry.status, retry.totalAmountMinor]).toStrictEqual([initial.quoteNumber, 2, 'DRAFT', 0])
    expect(retry.lines).toStrictEqual([{ ...other, unit: limit }])
    expect(actions).toStrictEqual(['quote.created', 'quote.revised'])
  },
)
