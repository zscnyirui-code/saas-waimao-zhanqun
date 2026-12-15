// E1-05: pure, synthetic, nonpayable draft snapshots. No account lookup, approval or dispatch.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createTransactionalDocsEngine, type ProformaInvoiceRenderInput as Input } from '../src/index.ts'

const engine = createTransactionalDocsEngine()
const a = { sku: 'A', description: 'Free sample', quantity: 1200, unitPriceMinor: 0 }
const b = { ...a, sku: 'B' }
const c = { ...a, sku: 'C', quantity: 3 }
const d = { ...c, sku: 'D' }
const labels = {
  en: { qty: 'Qty', price: 'Unit Price', amount: 'Amount', total: 'Total Amount' },
  'zh-CN': { qty: '数量', price: '单价', amount: '小计金额', total: '合计总金额' },
}

function render(locale: Input['locale'], lines: Input['quote']['lines'], version = 1) {
  const input: Input = {
    quote: {
      id: 'draft-' + version,
      quoteNumber: 'QT-2031-0001',
      version,
      tenantId: 'test-tenant',
      inquiryId: 'test-inquiry',
      currency: 'USD',
      incoterm: 'FOB',
      taxResponsibilityHint: 'Sample terms',
      lines,
      totalAmountMinor: 0,
      payoutAccountId: 'test-payout',
      verificationQrToken: 'test-verification',
      buyerViewToken: 'test-view',
      validUntilIso: '2031-04-12T10:00:00Z',
      status: 'DRAFT',
      approvedByUserId: null,
    },
    sellerLegalName: 'Fixture seller',
    sellerAddress: 'Sample address',
    buyerCompanyName: 'Sample buyer',
    buyerContactName: 'Sample contact',
    beneficiaryBankName: 'NOT-A-BANK',
    maskedBeneficiaryAccount: 'NOT-AN-ACCOUNT',
    verificationBaseUrl: 'https://sample.invalid',
    locale,
    nowIso: '2031-04-05T10:00:00Z',
  }
  const original = structuredClone(input)
  const doc = engine.renderProformaInvoice(input)
  expect(input).toStrictEqual(original)
  expect(doc.documentNumber).toBe(version === 1 ? 'QT-2031-0001' : 'QT-2031-0001-v2')
  expect(doc.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
  for (const text of [doc.plainText, doc.html]) {
    expect(text).toContain(labels[locale].total + ': USD 0.00')
    expect(text).not.toContain(input.beneficiaryBankName)
    expect(text).not.toContain(input.maskedBeneficiaryAccount)
    expect(text).not.toContain(doc.verificationUrl)
  }
  expect(doc.contentSha256).toBe(createHash('sha256').update(doc.html).digest('hex'))
  return doc
}

function rows(doc: ReturnType<typeof render>) {
  const body = doc.html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? ''
  const html = Array.from(body.matchAll(/<tr>([\s\S]*?)<\/tr>/g), (row) =>
    Array.from((row[1] ?? '').matchAll(/<t[hd]\b[^>]*>([^<]*)<\/t[hd]>/g), (cell) => cell[1]),
  )
  return { html, text: doc.plainText.split('\n').filter((line) => /^\d+\. \[/.test(line)) }
}

describe.each(['en', 'zh-CN'] as const)('%s quantity labels', (locale) => {
  function expected(items: [string, string][]) {
    const t = labels[locale]
    return {
      html: items.map(([sku, qty]) => [sku, 'Free sample', qty.replaceAll('&', '&amp;'), 'USD 0.00', 'USD 0.00']),
      text: items.map(
        ([sku, qty], i) => i + 1 + '. [' + sku + '] Free sample | ' + t.qty + ': ' + qty + ' | ' + t.price + ': USD 0.00 | ' + t.amount + ': USD 0.00',
      ),
    }
  }

  it('keeps the legacy quantity and makes null indistinguishable from omission on paper', () => {
    const old = render(locale, [a, b, c, d])
    expect(rows(old)).toStrictEqual(
      expected([
        ['A', '1,200'],
        ['B', '1,200'],
        ['C', '3'],
        ['D', '3'],
      ]),
    )
    const noUnits = [a, b, c, d].map((line) => ({ ...line, unit: null }))
    expect(render(locale, noUnits)).toStrictEqual(old)
  })

  it('preserves each literal unit next to its own quantity, not the price or a shared heading', () => {
    const cartons = { ...a, unit: 'cartons' }
    const pieces = { ...b, unit: '件' }
    const empty = { ...c, unit: null }
    const first = render(locale, [cartons, pieces, empty, d])
    const packs = { ...b, unit: 'sets & pairs' }
    const next = render(locale, [packs, empty, d, cartons], 2)
    expect([rows(first), rows(next)]).toStrictEqual([
      expected([
        ['A', '1,200 cartons'],
        ['B', '1,200 件'],
        ['C', '3'],
        ['D', '3'],
      ]),
      expected([
        ['B', '1,200 sets & pairs'],
        ['C', '3'],
        ['D', '3'],
        ['A', '1,200 cartons'],
      ]),
    ])
    expect(first.contentSha256).not.toBe(render(locale, [a, b, c, d]).contentSha256)
  })
})
