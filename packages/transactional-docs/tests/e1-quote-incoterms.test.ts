// E1-01/05/11. Actual zero-amount draft → bilingual proforma previews, with no approval or provider.
// Responsibility matrix: ICC, Using the Incoterms 2020 Rules to Manage Tariff Risk, April 2025, §3 p.2.
// https://iccwbo.org/wp-content/uploads/sites/3/2025/04/2025.04_Using_Incoterms_to-Manage_Tariff_Risks.pdf#page=2
import { randomBytes } from 'node:crypto'
import type { TenantContext } from '@platform/core'
import { createTradePaymentsService, type IncotermCode, type QuoteVersionRecord } from '@platform/trade-payments'
import { expect, it } from 'vitest'
import { createTransactionalDocsEngine } from '../src/index.ts'

const owner: TenantContext = {
  tenantId: 'e1000000-0000-4000-8000-000000000916',
  userId: 'fixture-owner',
  membershipId: 'fixture-member',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'UTC',
  requestId: 'terms-preview',
  ip: null,
  country: 'MY',
}
const nowIso = '2031-04-01T00:00:00Z'
const docs = createTransactionalDocsEngine()
const accountLabel = 'FIXTURE-NOT-AN-ACCOUNT'

async function draft(code: string) {
  const trade = createTradePaymentsService({
    get paymentAdapter(): never {
      throw new Error('No provider in draft preview')
    },
    signingSecret: randomBytes(32).toString('hex'),
    now: () => new Date(nowIso),
    audit: { record: async () => {} },
  })
  const account = await trade.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Sample seller',
    maskedAccountDisplay: accountLabel,
    stepUpVerified: true,
    ownerConsented: true,
  })
  const quote = await trade.createQuoteDraft(owner, {
    inquiryId: 'sample-inquiry',
    currency: 'USD',
    payoutAccountId: account.id,
    incoterm: code as IncotermCode,
    validUntilIso: '2031-05-01T00:00:00Z',
    lines: [{ sku: 'SAMPLE', description: 'Packing sample', quantity: 1, unitPriceMinor: 0 }],
  })
  expect([quote.status, quote.approvedByUserId, quote.incoterm, quote.totalAmountMinor]).toEqual(['DRAFT', null, code, 0])
  return quote
}

function notice(quote: QuoteVersionRecord, locale: 'zh-CN' | 'en') {
  const isEn = locale === 'en'
  const preview = docs.renderProformaInvoice({
    quote,
    locale,
    nowIso,
    sellerLegalName: 'Sample seller',
    sellerAddress: 'Sample location',
    buyerCompanyName: 'Sample buyer',
    buyerContactName: 'Sample team',
    maskedBeneficiaryAccount: accountLabel,
    beneficiaryBankName: 'Fixture only',
    verificationBaseUrl: 'https://preview.invalid',
  })
  expect(preview.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
  for (const text of [preview.html, preview.plainText]) {
    expect(text).toContain(isEn ? 'Total Amount: USD 0.00' : '合计总金额: USD 0.00')
    expect(text.includes(accountLabel) || text.includes(preview.verificationUrl)).toBe(false)
  }
  const title = (isEn ? 'Trade Terms & Tax Responsibility' : '贸易条款与税费责任提示') + ' (' + quote.incoterm + ')'
  const line = preview.plainText.split('\n').find((value) => value.startsWith(title + ': '))
  expect(line).toBeDefined()
  const plain = line?.slice(title.length + 2) ?? ''
  const section = preview.html.match(/<section class="tax-box">([\s\S]*?)<\/section>/)?.[1] ?? ''
  expect(section).toContain(title.replace('&', '&amp;'))
  const escaped = plain
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll("'", '&#39;')
    .replaceAll('"', '&quot;')
    .replaceAll('=', '&#61;')
  expect(section).toContain('<p>' + escaped + '</p>')
  return plain
}

function checkCustom(quote: QuoteVersionRecord) {
  const text = quote.taxResponsibilityHint + ' <sample & note>'
  for (const locale of ['en', 'zh-CN'] as const) {
    expect(notice({ ...quote, taxResponsibilityHint: text }, locale)).toBe(text)
  }
}

// Freeze only the existing wording at 4fbe1963, not the layout or wording for newly supported terms.
const legacy = [
  {
    code: 'EXW',
    zh: 'EXW（工厂交货）：买家承担全部出口清关、国际运输及目的国进口关税与税费；平台不代算进口税费。',
    en: 'EXW (Ex Works): The buyer is responsible for all export customs clearance, international transport, and import duties and taxes in the destination country. The platform does not calculate import duties or taxes.',
  },
  {
    code: 'FOB',
    zh: 'FOB（装运港船上交货）：卖家承担装运前出口清关及装船费用，买家承担海运费及目的国进口关税与税费；平台不代算进口税费。',
    en: 'FOB (Free On Board): The seller handles export customs clearance before shipment and pays for loading. The buyer pays for ocean freight and import duties and taxes in the destination country. The platform does not calculate import duties or taxes.',
  },
  {
    code: 'CIF',
    zh: 'CIF（成本加保险费加运费）：卖家承担运费与保险至目的港，买家承担目的港清关、进口关税及当地税费；平台不代算进口税费。',
    en: 'CIF (Cost, Insurance and Freight): The seller pays for freight and insurance to the destination port. The buyer is responsible for customs clearance at that port, import duties, and local taxes. The platform does not calculate import duties or taxes.',
  },
  {
    code: 'DAP',
    zh: 'DAP（目的地交货）：卖家承担运至指定目的地的运费与风险，买家承担目的国进口清关、进口关税及当地税费；平台不代算进口税费。',
    en: 'DAP (Delivered at Place): The seller bears the freight costs and risk of transport to the named destination. The buyer is responsible for import customs clearance, import duties, and local taxes in the destination country. The platform does not calculate import duties or taxes.',
  },
  {
    code: 'DDP',
    zh: 'DDP（完税后交货）：卖家承担运至指定目的地并完成目的国进口清关、进口关税与税费的责任；平台仅汇总货款，不代算进口税费。',
    en: 'DDP (Delivered Duty Paid): The seller is responsible for delivery to the named destination, import customs clearance, and import duties and taxes in the destination country. The platform only totals the price of the goods and does not calculate import duties or taxes.',
  },
]

it.each(legacy)('preserves the existing $code defaults and merchant text in both output formats', async ({ code, zh, en }) => {
  const quote = await draft(code)
  expect(quote.taxResponsibilityHint).toBe(zh)
  expect(notice(quote, 'zh-CN')).toBe(zh)
  expect(notice(quote, 'en')).toBe(en)
  checkCustom(quote)
})

it.each(['FCA', 'CPT', 'CIP', 'DPU', 'FAS', 'CFR'])('explains %s clearance and applicable import duties without calculating them', async (code) => {
  const quote = await draft(code)
  const zh = notice(quote, 'zh-CN')
  expect(zh).toBe(quote.taxResponsibilityHint)
  expect(zh).toContain(code)
  const whoZh = zh.split(/(买方|买家|卖方|卖家|平台)/)
  const zhFor = (party: RegExp) => whoZh.filter((_, i) => party.test(whoZh[i - 1] ?? '')).join(' ')
  expect(zhFor(/卖/)).toMatch(/出口.*(?:清关|报关|通关)/)
  expect(zhFor(/买/)).toMatch(/进口.*(?:清关|报关|通关)/)
  expect(zhFor(/买/)).toMatch(/关税/)
  expect(zhFor(/买/)).toMatch(/适用|如有|若有|应缴|应付|应纳|需缴|如需|按需/)
  expect(zhFor(/平台/)).toMatch(/不.*(?:算|估)/)

  const en = notice(quote, 'en')
  expect(en).toContain(code)
  expect(en).not.toMatch(/\p{Script=Han}/u)
  const who = en.toLowerCase().split(/\b(seller|buyer|platform)\b/)
  const enFor = (party: string) => who.filter((_, i) => who[i - 1] === party).join(' ')
  expect(enFor('seller')).toMatch(/export.*(?:clearance|formalities)|clear.*export/)
  expect(enFor('buyer')).toMatch(/import.*(?:clearance|formalities)|clear.*import/)
  expect(enFor('buyer')).toMatch(/\b(?:duties|duty|tariffs?)\b/)
  expect(enFor('buyer')).toMatch(/applicable|\bany\b|\bdue\b|payable|required|if imposed/)
  expect(enFor('platform')).toMatch(/(?:not|never|no\b|n't).*(?:calculat|comput|estimat)/)

  if (code === 'FAS' || code === 'CFR') {
    expect(zh).toMatch(/仅|只|限/)
    expect(zh).toMatch(/海运|海上/)
    expect(zh).toContain('内河')
    expect(en).toMatch(/\b(?:only|limited|exclusively|restricted|solely)\b/i)
    expect(en).toMatch(/\b(?:sea|maritime|ocean)\b/i)
    expect(en).toMatch(/\binland waterways?\b/i)
  }
  checkCustom(quote)
})
