// E1-05/11: only local draft creation and document rendering. No approval, sending or settlement.
import { createHash, randomBytes } from 'node:crypto'
import type { TenantContext } from '@platform/core'
import { createTradePaymentsService, type IncotermCode, type QuoteVersionRecord } from '@platform/trade-payments'
import { expect, it } from 'vitest'
import { createTransactionalDocsEngine } from '../src/index.ts'

const owner: TenantContext = {
  tenantId: 'e1000000-0000-4000-8000-000000000698',
  userId: 'sample-owner',
  membershipId: 'demo-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'UTC',
  requestId: 'preview',
  ip: null,
  country: 'MY',
}
const nowIso = '2031-04-01T00:00:00Z'
const docs = createTransactionalDocsEngine()

async function draft(incoterm: IncotermCode) {
  const service = createTradePaymentsService({
    get paymentAdapter(): never {
      throw new Error('No provider in this offline preview')
    },
    signingSecret: randomBytes(32).toString('hex'),
    now: () => new Date(nowIso),
    audit: { record: async () => {} },
  })
  const account = await service.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Example Seller',
    maskedAccountDisplay: 'DEMO-ONLY-****-TEST',
    stepUpVerified: true,
    ownerConsented: true,
  })
  return service.createQuoteDraft(owner, {
    inquiryId: 'sample',
    payoutAccountId: account.id,
    currency: 'USD',
    incoterm,
    validUntilIso: '2031-05-01T00:00:00Z',
    lines: [{ sku: 'SAMPLE', description: 'Sample item', quantity: 5, unitPriceMinor: 255 }],
  })
}

function notice(quote: QuoteVersionRecord, locale: 'en' | 'zh-CN') {
  const before = JSON.stringify(quote)
  const doc = docs.renderProformaInvoice({
    quote,
    locale,
    nowIso,
    sellerLegalName: 'Example Seller',
    sellerAddress: 'Example Address',
    buyerCompanyName: 'Example Buyer',
    buyerContactName: 'Sample',
    beneficiaryBankName: 'Hidden Example Bank',
    maskedBeneficiaryAccount: 'DEMO-ONLY-****-TEST',
    verificationBaseUrl: 'https://example.invalid',
  })
  expect(JSON.stringify(quote) === before).toBe(true)
  expect(quote.totalAmountMinor).toBe(1275)
  expect(doc.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
  expect(doc.contentSha256).toBe(createHash('sha256').update(doc.html).digest('hex'))
  for (const output of [doc.html, doc.plainText]) {
    expect(output.includes(locale === 'en' ? 'Total Amount: USD 12.75' : '合计总金额: USD 12.75')).toBe(true)
    expect(output.includes('DEMO-ONLY-****-TEST')).toBe(false)
    expect(output.includes(doc.verificationUrl)).toBe(false)
  }
  const title = locale === 'en' ? 'Trade Terms & Tax Responsibility' : '贸易条款与税费责任提示'
  const prefix = title + ' (' + quote.incoterm + ')'
  const section = doc.html.match(/<section class="tax-box">([\s\S]*?)<\/section>/)?.[1] ?? ''
  expect(section).toContain(prefix.replace('&', '&amp;'))
  const html = section.match(/<p>(.*?)<\/p>/)?.[1]
  const line = doc.plainText.split('\n').find((value) => value.startsWith(prefix + ': '))
  expect(html).toBeTruthy()
  expect(line).toBeTruthy()
  return { html, plain: line?.slice(prefix.length + 2) ?? '' }
}

// Match responsibilities, not a specific English translation.
it.each(['EXW', 'FOB', 'CIF', 'DAP', 'DDP'] as const)('renders the %s default in English in both responsibility sections', async (term) => {
  const quote = await draft(term)
  const { html, plain } = notice(quote, 'en')
  expect(html).toBe(plain.replaceAll('&', '&amp;').replaceAll("'", '&#39;').replaceAll('"', '&quot;'))
  expect(plain).not.toMatch(/\p{Script=Han}/u)
  expect(plain).toMatch(/\bplatform\b.*(?:not|never|no\b|n't).*?(?:calculat|comput|estimat)/i)
  const clauses = plain.toLowerCase().split(/\b(buyer|seller|platform)\b/)
  const forParty = (party: string) => clauses.filter((_, i) => clauses[i - 1] === party).join(' ')
  const importer = forParty(term === 'DDP' ? 'seller' : 'buyer')
  expect(importer).toMatch(/import/i)
  expect(importer).toMatch(/dut(?:ies|y)/i)
  expect(importer).toMatch(/tax/i)
  if (term === 'EXW' || term === 'FOB') {
    expect(forParty(term === 'EXW' ? 'buyer' : 'seller')).toMatch(/export/i)
    expect(forParty('buyer')).toMatch(/transport|freight|shipping|carriage/i)
  }
  if (term === 'CIF') {
    expect(forParty('seller')).toMatch(/freight|transport|shipping|carriage/i)
    expect(forParty('seller')).toMatch(/insur/i)
  }
  if (term === 'FOB') expect(forParty('seller')).toMatch(/load|aboard|on board/i)
  if (term === 'DAP') expect(forParty('seller')).toMatch(/risk/i)
  if (term === 'DDP') expect(forParty('platform')).toMatch(/goods|merchandise|products/i)
})

it('preserves all five original Chinese notices from the quote service', async () => {
  for (const term of ['EXW', 'FOB', 'CIF', 'DAP', 'DDP'] as const) {
    const quote = await draft(term)
    expect(quote.taxResponsibilityHint).toContain('不代算进口税费')
    expect(notice(quote, 'zh-CN')).toStrictEqual({ html: quote.taxResponsibilityHint, plain: quote.taxResponsibilityHint })
  }
})

it('does not rewrite custom, almost-default or mismatched notices, and still escapes HTML', async () => {
  const quote = await draft('FOB')
  const other = await draft('DAP')
  for (const locale of ['en', 'zh-CN'] as const) {
    for (const text of [quote.taxResponsibilityHint + ' ', other.taxResponsibilityHint, '双方约定：A & B <sample>']) {
      expect(notice({ ...quote, taxResponsibilityHint: text }, locale)).toStrictEqual({
        html: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
        plain: text,
      })
    }
  }
})
