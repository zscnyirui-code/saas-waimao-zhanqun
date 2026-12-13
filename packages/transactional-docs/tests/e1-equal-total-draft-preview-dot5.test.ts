// E1-01/05/07: explicitly hand each local draft snapshot to the document renderer.
// No buyer links are followed. No approval, dispatch, payment adapter or live bank data.
import { randomBytes, randomUUID } from 'node:crypto'
import type { TenantContext } from '@platform/core'
import { createTradePaymentsService, type QuoteVersionRecord } from '@platform/trade-payments'
import { afterEach, expect, it, vi } from 'vitest'
import { createTransactionalDocsEngine } from '../src/index.ts'

const labels = {
  en: { draft: 'DRAFT — NOT VALID FOR PAYMENT / DO NOT PAY', qty: 'Qty', price: 'Unit Price', amount: 'Amount', total: 'Total Amount', version: 'Version' },
  'zh-CN': { draft: '草稿预览 — 不可作为付款凭证，请勿付款', qty: '数量', price: '单价', amount: '小计金额', total: '合计总金额', version: '版本' },
}

const nowIso = '2031-07-14T09:00:00Z'
const nonBank = 'FIXTURE-NOT-A-BANK'
const nonAccount = 'DUMMY-NO-ACCOUNT'

afterEach(() => {
  vi.unstubAllGlobals()
})

// Independent display oracles: same 156,000 minor units in both versions, never a currency conversion.
// In each pair: unit price then extended amount, by row in the expected display order.
const cases = [
  {
    currency: 'JPY',
    v1: [
      ['120', '144,000'],
      ['300', '12,000'],
    ],
    v2: [
      ['330', '33,000'],
      ['123', '123,000'],
    ],
    total: '156,000',
  },
  {
    currency: 'USD',
    v1: [
      ['1.20', '1,440.00'],
      ['3.00', '120.00'],
    ],
    v2: [
      ['3.30', '330.00'],
      ['1.23', '1,230.00'],
    ],
    total: '1,560.00',
  },
  {
    currency: 'KWD',
    v1: [
      ['0.120', '144.000'],
      ['0.300', '12.000'],
    ],
    v2: [
      ['0.330', '33.000'],
      ['0.123', '123.000'],
    ],
    total: '156.000',
  },
] as const

it.each(cases)(
  '$currency: bilingual previews use the current row order, prices and quantities even when the total is unchanged',
  async ({ currency, v1, v2, total }) => {
    const owner: TenantContext = {
      tenantId: randomUUID(),
      userId: 'sample-owner',
      membershipId: 'sample-membership',
      role: 'OWNER',
      grants: [],
      trustLevel: 'T2',
      locale: 'zh-CN',
      timeZone: 'UTC',
      requestId: 'equal-total-preview',
      ip: null,
      country: 'MY',
    }
    const actions: string[] = []
    const offline = vi.fn((): never => {
      throw new Error('No remote or payment operation in a local draft preview')
    })
    vi.stubGlobal('fetch', offline)
    const trade = createTradePaymentsService({
      get paymentAdapter(): never {
        return offline()
      },
      signingSecret: randomBytes(32).toString('hex'),
      now: () => new Date(nowIso),
      audit: {
        async record(entry) {
          if (entry.targetType === 'quote') actions.push(entry.action)
        },
      },
    })
    const account = await trade.proposePayoutAccount(owner, {
      channel: 'BANK_BENEFICIARY',
      beneficiaryName: 'Local fixture only',
      maskedAccountDisplay: nonAccount,
      stepUpVerified: true,
      ownerConsented: true,
    })
    const docs = createTransactionalDocsEngine()
    const initial = await trade.createQuoteDraft(owner, {
      inquiryId: 'packing-options',
      payoutAccountId: account.id,
      currency,
      incoterm: 'FOB',
      validUntilIso: '2031-07-21T09:00:00Z',
      lines: [
        { sku: 'LT', description: 'Lamp', quantity: 1200, unitPriceMinor: 120 },
        { sku: 'BR', description: 'Bracket', quantity: 40, unitPriceMinor: 300 },
      ],
    })

    function preview(quote: QuoteVersionRecord, version: 1 | 2, rows: readonly (readonly [string, string, string, string, string])[]) {
      expect(quote.status).toBe('DRAFT')
      expect(quote.approvedByUserId).toBeNull()
      expect(quote.inquiryId).toBe(initial.inquiryId)
      expect(quote.quoteNumber).toBe(initial.quoteNumber)
      expect(quote.version).toBe(version)
      expect(quote.currency).toBe(currency)
      expect(quote.totalAmountMinor).toBe(156000)
      const documentNumber = version === 1 ? initial.quoteNumber : initial.quoteNumber + '-v2'
      const before = JSON.stringify(quote)
      for (const locale of ['en', 'zh-CN'] as const) {
        const t = labels[locale]
        const doc = docs.renderProformaInvoice({
          quote,
          locale,
          nowIso,
          sellerLegalName: 'Fixture exporter',
          sellerAddress: 'Sample showroom',
          buyerCompanyName: 'Example buyer',
          buyerContactName: 'Fixture buyer',
          beneficiaryBankName: nonBank,
          maskedBeneficiaryAccount: nonAccount,
          verificationBaseUrl: 'https://preview.example.invalid',
        })
        expect(doc.documentNumber).toBe(documentNumber)
        expect(doc.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
        for (const output of [doc.html, doc.plainText]) {
          expect(output.includes(t.draft)).toBe(true)
          expect(output.includes(t.total + ': ' + currency + ' ' + total)).toBe(true)
          expect([nonBank, nonAccount, '/_api/invoice-verify/'].some((value) => output.includes(value))).toBe(false)
        }
        expect(doc.html.includes(documentNumber + ' | <strong>' + t.version + ':</strong> v' + version)).toBe(true)
        expect(doc.plainText.includes(documentNumber + ' (v' + version + ')')).toBe(true)
        const body = doc.html.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/)?.[1] ?? ''
        const actualRows = Array.from(body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g), (row) =>
          Array.from((row[1] ?? '').matchAll(/<t[hd]\b[^>]*>([^<]*)<\/t[hd]>/g), (cell) => cell[1]),
        )
        expect(actualRows).toStrictEqual(rows.map(([sku, desc, qty, unit, amount]) => [sku, desc, qty, currency + ' ' + unit, currency + ' ' + amount]))
        const plainItems = doc.plainText.split('\n').filter((line) => /^\d+\. \[/.test(line))
        expect(plainItems).toStrictEqual(
          rows.map(
            ([sku, desc, qty, unit, amount], idx) =>
              `${idx + 1}. [${sku}] ${desc} | ${t.qty}: ${qty} | ${t.price}: ${currency} ${unit} | ${t.amount}: ${currency} ${amount}`,
          ),
        )
        expect(JSON.stringify(quote) === before).toBe(true)
      }
    }

    preview(initial, 1, [
      ['LT', 'Lamp', '1,200', ...v1[0]],
      ['BR', 'Bracket', '40', ...v1[1]],
    ])
    const revised = await trade.reviseQuote(owner, initial.id, [
      { sku: 'BR', description: 'Bracket', quantity: 100, unitPriceMinor: 330 },
      { sku: 'LT', description: 'Lamp', quantity: 1000, unitPriceMinor: 123 },
    ])
    expect(revised.id).not.toBe(initial.id)
    preview(revised, 2, [
      ['BR', 'Bracket', '100', ...v2[0]],
      ['LT', 'Lamp', '1,000', ...v2[1]],
    ])
    expect(actions).toStrictEqual(['quote.created', 'quote.revised'])
    expect(trade.listSettlementRows(owner.tenantId)).toHaveLength(0)
    expect(offline).not.toHaveBeenCalled()
  },
)
