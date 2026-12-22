import { describe, expect, it } from 'vitest'
import { renderProformaInvoiceDocument } from '../src/proforma.ts'
import type { ProformaInvoiceRenderInput } from '../src/types.ts'

function makeDraftInput(locale: 'en' | 'zh-CN', incotermPlace?: string): ProformaInvoiceRenderInput {
  return {
    locale,
    nowIso: '2026-12-21T00:00:00.000Z',
    sellerLegalName: 'Shenzhen Lumina Co., Ltd.',
    sellerAddress: 'No. 18 Hi-Tech Road, Shenzhen',
    buyerCompanyName: 'Nordic Retail AB',
    buyerContactName: 'Erik Lind',
    maskedBeneficiaryAccount: '****9981',
    beneficiaryBankName: 'HSBC HK',
    verificationBaseUrl: 'https://verify.example.com/q',
    quote: {
      id: 'q-dap-1',
      tenantId: 'tenant-1',
      inquiryId: 'inq-1',
      quoteNumber: 'QT-2026-0001',
      version: 1,
      status: 'DRAFT',
      currency: 'USD',
      incoterm: 'DAP',
      ...(incotermPlace !== undefined ? { incotermPlace } : {}),
      lines: [
        {
          sku: 'LED-100',
          description: 'Industrial High Bay 100W',
          quantity: 10,
          unitPriceMinor: 5000,
        },
      ],
      totalAmountMinor: 50000,
      taxResponsibilityHint: 'DAP：卖方承担运抵指定目的地卸货前费用，进口清关与税费由买方承担。',
      payoutAccountId: 'pa-1',
      validUntilIso: '2027-01-31T00:00:00.000Z',
      verificationQrToken: 'qr-demo',
      approvedByUserId: null,
      buyerViewToken: 'bvt-demo',
    },
  }
}

describe('E1-QUOTE-INCOTERM-PLACE: bilingual proforma HTML & plainText preview', () => {
  it('renders distinct DAP places in en and zh-CN HTML and plainText without cross-contamination, and omits place when undefined', () => {
    const hamburgEn = renderProformaInvoiceDocument(makeDraftInput('en', '  Hamburg Warehouse 4  '))
    const rotterdamZh = renderProformaInvoiceDocument(makeDraftInput('zh-CN', 'Rotterdam Gate <B>&2'))
    const plainDap = renderProformaInvoiceDocument(makeDraftInput('en'))

    expect(hamburgEn.html).toContain('DAP Hamburg Warehouse 4')
    expect(hamburgEn.plainText).toContain('Incoterm: DAP Hamburg Warehouse 4')
    expect(hamburgEn.plainText).not.toContain('Rotterdam')

    expect(rotterdamZh.html).toContain('DAP Rotterdam Gate &lt;B&gt;&amp;2')
    expect(rotterdamZh.html).not.toContain('Rotterdam Gate <B>')
    expect(rotterdamZh.plainText).toContain('贸易术语: DAP Rotterdam Gate <B>&2')
    expect(rotterdamZh.plainText).not.toContain('Hamburg')

    expect(plainDap.html).toContain('<strong>Incoterm:</strong> DAP |')
    expect(plainDap.plainText).toContain('Incoterm: DAP |')
  })

  it('rejects empty or >200 character incotermPlace on direct snapshot rendering', () => {
    expect(() => renderProformaInvoiceDocument(makeDraftInput('en', '   '))).toThrow()
    expect(() => renderProformaInvoiceDocument(makeDraftInput('zh-CN', '港'.repeat(201)))).toThrow()
  })
})
