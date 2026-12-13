// E1-06/08、E2-05：串联已审报价、买家查看、单据渲染和收款户核验。只读本地返回值，不访问核验站点。
import { randomBytes } from 'node:crypto'
import type { AuditEntry, TenantContext } from '@platform/core'
import { createTradePaymentsService } from '@platform/trade-payments'
import { afterEach, expect, it, vi } from 'vitest'
import { createTransactionalDocsEngine } from '../src/index.ts'

const owner: TenantContext = {
  tenantId: 'e1020000-0000-4000-8000-000000000001',
  userId: 'sample-owner',
  membershipId: 'sample-membership',
  role: 'OWNER',
  grants: [],
  trustLevel: 'T2',
  locale: 'zh-CN',
  timeZone: 'UTC',
  requestId: 'invoice-preview',
  ip: null,
  country: 'MY',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('同一已审报价重复查看只记首次，中英文形式发票与核验结果均对应原单和锁定收款户', async () => {
  const nowIso = '2031-07-14T09:00:00Z'
  const events: AuditEntry[] = []
  const offline = vi.fn((): never => {
    throw new Error('No payment or network access in a local document read')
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
        events.push(entry)
      },
    },
  })
  const account = await trade.proposePayoutAccount(owner, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Sample Lighting (Fixture Only)',
    maskedAccountDisplay: 'DEMO-ONLY-****-TEST',
    stepUpVerified: true,
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const draft = await trade.createQuoteDraft(owner, {
    inquiryId: 'sample-inquiry',
    payoutAccountId: account.id,
    currency: 'USD',
    incoterm: 'FOB',
    validUntilIso: '2031-07-21T09:00:00Z',
    lines: [
      { sku: 'LAMP', description: 'Demo fixture', quantity: 4, unitPriceMinor: 25000 },
      { sku: 'CLIP', description: 'Demo clip', quantity: 3, unitPriceMinor: 125 },
    ],
  })
  const approved = await trade.approveAndSendQuote(owner, draft.id)
  expect(approved.status).toBe('SENT')
  expect(approved.approvedByUserId).toBe(owner.userId)
  expect(approved.totalAmountMinor).toBe(100375)
  const views = () => events.filter((entry) => entry.action === 'quote.viewed')
  expect(views()).toHaveLength(0)
  const docs = createTransactionalDocsEngine()
  const origin = 'https://invoices.example.invalid'
  for (const locale of ['en', 'zh-CN'] as const) {
    const quote = trade.viewQuoteByBuyerToken(approved.buyerViewToken)
    expect(quote.status).toBe('VIEWED')
    expect(quote.id).toBe(draft.id)
    expect(quote.payoutAccountId).toBe(account.id)
    expect(quote.totalAmountMinor).toBe(approved.totalAmountMinor)
    expect(views()).toMatchObject([{ tenantId: owner.tenantId, actor: { type: 'BUYER' }, targetType: 'quote', targetId: draft.id }])

    const doc = docs.renderProformaInvoice({
      quote,
      locale,
      nowIso,
      sellerLegalName: account.beneficiaryName,
      sellerAddress: 'Demo showroom',
      buyerCompanyName: 'Example Lighting Buyer',
      buyerContactName: 'Sample Buyer',
      beneficiaryBankName: 'Fixture only, not a bank',
      maskedBeneficiaryAccount: account.maskedAccountDisplay,
      verificationBaseUrl: origin,
    })
    expect(doc.statusBanner).toBe('OFFICIAL_ACTIVE')
    expect(doc.documentNumber).toBe(approved.quoteNumber)
    const total = locale === 'en' ? 'Total Amount: USD 1,003.75' : '合计总金额: USD 1,003.75'
    // 不把含签名链接的整份单据交给断言，失败日志也不打印链接。
    for (const content of [doc.html, doc.plainText]) {
      for (const field of [approved.quoteNumber, total, account.beneficiaryName, account.maskedAccountDisplay, doc.verificationUrl]) {
        expect(content.includes(field), locale + ': missing invoice field').toBe(true)
      }
    }
    const href = doc.html.match(/<a href="([^"]+)"/)?.[1]
    expect(href === doc.verificationUrl).toBe(true)
    const link = new URL(doc.verificationUrl)
    expect(link.origin).toBe(origin)
    const route = '/_api/invoice-verify/'
    expect(link.pathname.startsWith(route)).toBe(true)
    const verified = trade.verifyInvoiceQrToken(decodeURIComponent(link.pathname.slice(route.length)))
    expect(verified).toEqual({
      valid: true,
      quoteNumber: approved.quoteNumber,
      beneficiaryName: account.beneficiaryName,
      maskedAccountDisplay: account.maskedAccountDisplay,
    })
  }
  expect(views()).toHaveLength(1)
  expect(trade.listSettlementRows(owner.tenantId)).toEqual([])
  expect(offline).not.toHaveBeenCalled()
})
