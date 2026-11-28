import { createHash } from 'node:crypto'
import type { AdminLocale } from '@platform/core'
import { AppError, isRtl, SITE_LOCALES } from '@platform/core'
import type { WeeklyBusinessDigest } from '@platform/growth-ops'
import type { QuoteVersionRecord } from '@platform/trade-payments'
import { describe, expect, it } from 'vitest'
import type { MerchantNotificationTemplateKind, ProformaInvoiceRenderInput } from '../src/index.ts'
import { createTransactionalDocsEngine } from '../src/index.ts'

const TENANT_ID = '11111111-1111-4111-8111-111111111111'
const BASE_NOW_ISO = '2026-11-28T08:00:00.000Z'
const FUTURE_VALID_UNTIL_ISO = '2026-12-15T23:59:59.000Z'

function makeQuote(overrides?: Partial<QuoteVersionRecord>): QuoteVersionRecord {
  return {
    id: 'quote-2026-0001',
    quoteNumber: 'PI-2026-0001',
    version: 1,
    tenantId: TENANT_ID,
    inquiryId: 'inq-2026-0088',
    currency: 'USD',
    incoterm: 'FOB',
    taxResponsibilityHint: 'FOB Port Klang: import duties, customs clearance, and destination VAT are borne by the buyer.',
    lines: [
      {
        sku: 'LED-HB-150W',
        description: 'Industrial UFO High Bay LED Luminaire 150W IP65',
        quantity: 100,
        unitPriceMinor: 1_000,
        sourceFactId: 'fact-price-led-150w',
      },
      {
        sku: 'LED-DRV-MEANWELL',
        description: 'Dimmable Driver Spare Kit',
        quantity: 50,
        unitPriceMinor: 500,
        sourceFactId: 'fact-price-drv-kit',
      },
    ],
    totalAmountMinor: 125_000,
    payoutAccountId: 'payout-locked-001',
    verificationQrToken: 'qr-verify-token-2026-0001',
    buyerViewToken: 'buyer-view-token-2026-0001',
    validUntilIso: FUTURE_VALID_UNTIL_ISO,
    status: 'SENT',
    approvedByUserId: 'user-owner-lumina',
    ...overrides,
  }
}

function makeProformaInput(overrides?: Partial<ProformaInvoiceRenderInput>): ProformaInvoiceRenderInput {
  return {
    quote: makeQuote(),
    sellerLegalName: 'Lumina Lighting Manufacturing Sdn Bhd',
    sellerAddress: 'Lot 18, Jalan Perindustrian 4, 47100 Puchong, Selangor, Malaysia',
    buyerCompanyName: 'Nordic Warehouse Solutions GmbH',
    buyerContactName: 'Henrik Lindqvist',
    maskedBeneficiaryAccount: 'HSBC-MY ****8842',
    beneficiaryBankName: 'HSBC Bank Malaysia Berhad',
    payoutAccountInCooldown: false,
    verificationBaseUrl: 'https://lumina.example.com',
    locale: 'en',
    nowIso: BASE_NOW_ISO,
    ...overrides,
  }
}

function makeSampleDigest(overrides?: Partial<WeeklyBusinessDigest>): WeeklyBusinessDigest {
  return {
    tenantId: TENANT_ID,
    totalVisits: 1_280,
    botFilteredCount: 340,
    totalInquiries: 42,
    socialAttributedVisits: 310,
    socialAttributedInquiries: 15,
    conversionRateBps: 328,
    ...overrides,
  }
}

function expectSyncAppError(fn: () => unknown, expectedCode: AppError['code']): AppError {
  try {
    fn()
    expect.fail(`Expected AppError(${expectedCode}) to be thrown`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).toBe(expectedCode)
    return appErr
  }
}

describe('@platform/transactional-docs acceptance suite (PKG-28)', () => {
  describe('1. E1 Proforma Invoice status banners, currency minor units & anti-fraud guards', () => {
    it('renders OFFICIAL_ACTIVE proforma invoice for approved SENT quote with USD minor conversion, incoterm tax hint, masked beneficiary & verification URL', () => {
      const engine = createTransactionalDocsEngine()
      const rendered = engine.renderProformaInvoice(makeProformaInput())

      expect(rendered.statusBanner).toBe('OFFICIAL_ACTIVE')
      expect(rendered.documentNumber).toContain('PI-2026-0001')
      expect(rendered.verificationUrl).toBe('https://lumina.example.com/_api/invoice-verify/qr-verify-token-2026-0001')

      // USD 125,000 minor = 1,250.00 major; unit prices 10.00 and 5.00
      expect(rendered.html).toMatch(/1,250\.00/)
      expect(rendered.plainText).toMatch(/1,250\.00/)
      expect(rendered.html).toMatch(/10\.00/)
      expect(rendered.html).toMatch(/5\.00/)

      // Incoterm & E1-11 tax responsibility notice
      expect(rendered.html).toContain('FOB')
      expect(rendered.plainText).toContain('FOB')
      expect(rendered.html).toContain('import duties, customs clearance')
      expect(rendered.plainText).toContain('import duties, customs clearance')

      // Locked masked beneficiary account & anti-fraud QR verification path
      expect(rendered.html).toContain('HSBC-MY ****8842')
      expect(rendered.plainText).toContain('HSBC-MY ****8842')
      expect(rendered.html).toContain('HSBC Bank Malaysia Berhad')
      expect(rendered.html).toContain('/_api/invoice-verify/qr-verify-token-2026-0001')
      expect(rendered.plainText).toContain('/_api/invoice-verify/qr-verify-token-2026-0001')
    })

    it('renders zero-decimal currencies like JPY accurately without dividing minor units by 100', () => {
      const engine = createTransactionalDocsEngine()
      const jpyQuote = makeQuote({
        quoteNumber: 'PI-2026-0002',
        currency: 'JPY',
        lines: [
          {
            sku: 'CNC-SPINDLE-JP',
            description: 'High-Speed Spindle Assembly',
            quantity: 2,
            unitPriceMinor: 62_500,
          },
        ],
        totalAmountMinor: 125_000,
      })

      const rendered = engine.renderProformaInvoice(makeProformaInput({ quote: jpyQuote }))

      expect(rendered.statusBanner).toBe('OFFICIAL_ACTIVE')
      expect(rendered.html).toMatch(/125,000/)
      expect(rendered.plainText).toMatch(/125,000/)
      expect(rendered.html).toMatch(/62,500/)
      // Must never divide 0-exponent JPY by 100
      expect(rendered.html).not.toContain('1,250.00')
      expect(rendered.html).not.toContain('1250.00')
      expect(rendered.plainText).not.toContain('1,250.00')
      expect(rendered.plainText).not.toContain('1250.00')
    })

    it('enforces DRAFT_NOT_VALID_FOR_PAYMENT on unapproved DRAFT quotes in both en and zh-CN while hiding wire beneficiary account details', () => {
      const engine = createTransactionalDocsEngine()
      const draftQuote = makeQuote({
        status: 'DRAFT',
        approvedByUserId: null,
      })
      const maskedWireAccount = 'CITIBANK-SG ****9918'

      const renderedEn = engine.renderProformaInvoice(
        makeProformaInput({
          quote: draftQuote,
          maskedBeneficiaryAccount: maskedWireAccount,
          locale: 'en',
        }),
      )
      expect(renderedEn.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
      expect(renderedEn.html).toMatch(/draft|not valid for payment|do not pay/i)
      expect(renderedEn.plainText).toMatch(/draft|not valid for payment|do not pay/i)
      expect(renderedEn.html).not.toContain(maskedWireAccount)
      expect(renderedEn.plainText).not.toContain(maskedWireAccount)

      const renderedZh = engine.renderProformaInvoice(
        makeProformaInput({
          quote: draftQuote,
          maskedBeneficiaryAccount: maskedWireAccount,
          locale: 'zh-CN',
        }),
      )
      expect(renderedZh.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
      expect(renderedZh.html).toMatch(/草稿|请勿付款|不可作为付款|禁止付款|勿付款/)
      expect(renderedZh.plainText).toMatch(/草稿|请勿付款|不可作为付款|禁止付款|勿付款/)
      expect(renderedZh.html).not.toContain(maskedWireAccount)
      expect(renderedZh.plainText).not.toContain(maskedWireAccount)
    })

    it('marks quotes past validUntilIso (or with EXPIRED status) as EXPIRED_QUOTE', () => {
      const engine = createTransactionalDocsEngine()
      const pastDueQuote = makeQuote({
        status: 'SENT',
        validUntilIso: '2026-11-20T00:00:00.000Z',
      })

      const byTimestamp = engine.renderProformaInvoice(
        makeProformaInput({
          quote: pastDueQuote,
          nowIso: '2026-11-28T08:00:00.000Z',
        }),
      )
      expect(byTimestamp.statusBanner).toBe('EXPIRED_QUOTE')

      const byExplicitStatus = engine.renderProformaInvoice(
        makeProformaInput({
          quote: makeQuote({ status: 'EXPIRED' }),
          nowIso: BASE_NOW_ISO,
        }),
      )
      expect(byExplicitStatus.statusBanner).toBe('EXPIRED_QUOTE')
    })

    it('blocks official proforma generation with AppError(precondition_failed) when payoutAccountInCooldown is true (E2 24h anti-fraud cooldown)', () => {
      const engine = createTransactionalDocsEngine()

      expectSyncAppError(
        () =>
          engine.renderProformaInvoice(
            makeProformaInput({
              quote: makeQuote({ status: 'SENT', approvedByUserId: 'user-owner-lumina' }),
              payoutAccountInCooldown: true,
            }),
          ),
        'precondition_failed',
      )
    })
  })

  describe('2. Modern Web Guidance (responsive-table + sanitize-untrusted-html), @media print & SHA-256 integrity', () => {
    it('outputs accessible responsive-table markup (<div tabindex="0" role="region" aria-labelledby>, <caption id>, <thead>, <tbody>, <th scope="col">) and @media print CSS', () => {
      const engine = createTransactionalDocsEngine()
      const rendered = engine.renderProformaInvoice(makeProformaInput())

      const divTags = [...rendered.html.matchAll(/<div\b([^>]*)>/gi)].map((m) => m[1] ?? '')
      const regionAttrs = divTags.find((attrs) => /\btabindex="0"/i.test(attrs) && /\brole="region"/i.test(attrs) && /\baria-labelledby="[^"]+"/i.test(attrs))
      expect(regionAttrs).toBeDefined()

      const captionId = /\baria-labelledby="([^"]+)"/i.exec(regionAttrs ?? '')?.[1] ?? ''
      expect(captionId.length).toBeGreaterThan(0)
      expect(new RegExp(`<caption\\b[^>]*\\bid="${captionId}"[^>]*>`, 'i').test(rendered.html)).toBe(true)

      expect(rendered.html).toContain('<table')
      expect(rendered.html).toContain('<thead')
      expect(rendered.html).toContain('<tbody')
      expect(rendered.html).toMatch(/<th\b[^>]*\bscope="col"/i)
      expect(rendered.html).toContain('@media print')
    })

    it('strictly escapes malicious XSS payloads injected into buyerCompanyName, sellerLegalName, and line item descriptions', () => {
      const engine = createTransactionalDocsEngine()
      const xssPayload = '<script>alert(1)</script><img src=x onerror=evil()>'

      const rendered = engine.renderProformaInvoice(
        makeProformaInput({
          buyerCompanyName: `Buyer Corp ${xssPayload}`,
          sellerLegalName: `Seller Ltd ${xssPayload}`,
          quote: makeQuote({
            lines: [
              {
                sku: 'SKU-XSS-01',
                description: `Custom Valve ${xssPayload}`,
                quantity: 10,
                unitPriceMinor: 2_500,
              },
            ],
            totalAmountMinor: 25_000,
          }),
        }),
      )

      expect(rendered.html).not.toMatch(/<script/i)
      expect(rendered.html).not.toMatch(/onerror\s*=/i)
      expect(rendered.html).not.toMatch(/<img\b/i)
      expect(rendered.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    })

    it('computes exact SHA-256 digest of rendered HTML and supports both en and zh-CN bilingual proforma rendering', () => {
      const engine = createTransactionalDocsEngine()
      const renderedEn = engine.renderProformaInvoice(makeProformaInput({ locale: 'en' }))
      const renderedZh = engine.renderProformaInvoice(makeProformaInput({ locale: 'zh-CN' }))

      const expectedShaEn = createHash('sha256').update(renderedEn.html, 'utf8').digest('hex')
      const expectedShaZh = createHash('sha256').update(renderedZh.html, 'utf8').digest('hex')

      expect(renderedEn.contentSha256).toBe(expectedShaEn)
      expect(renderedZh.contentSha256).toBe(expectedShaZh)
      expect(renderedEn.contentSha256).not.toBe(renderedZh.contentSha256)

      expect(renderedEn.html).toMatch(/Proforma Invoice|Quotation/i)
      expect(renderedZh.html).toMatch(/形式发票|报价单/)
    })
  })

  describe('3. Bilingual merchant security, billing & weekly digest notifications (renderMerchantNotification)', () => {
    const BILINGUAL_ADMIN_LOCALES: readonly AdminLocale[] = ['zh-CN', 'en']

    it('renders OTP_VERIFICATION in both zh-CN and en with code and expiration minutes', () => {
      const engine = createTransactionalDocsEngine()
      const payload: MerchantNotificationTemplateKind = {
        kind: 'OTP_VERIFICATION',
        code: '739184',
        expiresMinutes: 10,
      }

      for (const locale of BILINGUAL_ADMIN_LOCALES) {
        const mail = engine.renderMerchantNotification(locale, payload)
        expect(mail.subject.trim().length).toBeGreaterThan(0)
        expect(mail.htmlBody.trim().length).toBeGreaterThan(0)
        expect(mail.textBody.trim().length).toBeGreaterThan(0)
        expect(mail.htmlBody).toContain('739184')
        expect(mail.textBody).toContain('739184')
        expect(mail.htmlBody).toContain('10')
        expect(mail.textBody).toContain('10')
      }

      const zhMail = engine.renderMerchantNotification('zh-CN', payload)
      expect(zhMail.subject).toMatch(/[\u4e00-\u9fff]/)
    })

    it('renders PAYOUT_ACCOUNT_COOLDOWN_ALERT in both zh-CN and en with masked account and effective timestamp', () => {
      const engine = createTransactionalDocsEngine()
      const payload: MerchantNotificationTemplateKind = {
        kind: 'PAYOUT_ACCOUNT_COOLDOWN_ALERT',
        maskedAccount: 'OCBC-MY ****5521',
        effectiveAtIso: '2026-11-29T08:00:00.000Z',
      }

      for (const locale of BILINGUAL_ADMIN_LOCALES) {
        const mail = engine.renderMerchantNotification(locale, payload)
        expect(mail.subject.trim().length).toBeGreaterThan(0)
        expect(mail.htmlBody).toContain('OCBC-MY ****5521')
        expect(mail.textBody).toContain('OCBC-MY ****5521')
        expect(mail.htmlBody).toContain('2026-11-29T08:00:00.000Z')
        expect(mail.textBody).toContain('2026-11-29T08:00:00.000Z')
      }
    })

    it('renders OWNERSHIP_TRANSFER_COOLDOWN_ALERT in both zh-CN and en with target email and cooldown timestamp', () => {
      const engine = createTransactionalDocsEngine()
      const payload: MerchantNotificationTemplateKind = {
        kind: 'OWNERSHIP_TRANSFER_COOLDOWN_ALERT',
        targetUserEmail: 'new-owner@lumina.example.com',
        effectiveAtIso: '2026-11-29T12:30:00.000Z',
      }

      for (const locale of BILINGUAL_ADMIN_LOCALES) {
        const mail = engine.renderMerchantNotification(locale, payload)
        expect(mail.subject.trim().length).toBeGreaterThan(0)
        expect(mail.htmlBody).toContain('new-owner@lumina.example.com')
        expect(mail.textBody).toContain('new-owner@lumina.example.com')
        expect(mail.htmlBody).toContain('2026-11-29T12:30:00.000Z')
        expect(mail.textBody).toContain('2026-11-29T12:30:00.000Z')
      }
    })

    it('renders FREE_FALLBACK_INQUIRY_ALERT in both zh-CN and en with depleted-wallet free email fallback notice', () => {
      const engine = createTransactionalDocsEngine()
      const payload: MerchantNotificationTemplateKind = {
        kind: 'FREE_FALLBACK_INQUIRY_ALERT',
        buyerName: 'Sofia Martinez',
        inquirySummary: 'Requesting FOB quote for 500 pcs solar floodlights',
        walletDepleted: true,
      }

      const zhMail = engine.renderMerchantNotification('zh-CN', payload)
      expect(zhMail.subject.trim().length).toBeGreaterThan(0)
      expect(zhMail.htmlBody).toContain('Sofia Martinez')
      expect(zhMail.textBody).toContain('500 pcs solar floodlights')
      expect(zhMail.htmlBody).toMatch(/余额|欠费|免费|保底|充值/)
      expect(zhMail.textBody).toMatch(/余额|欠费|免费|保底|充值/)

      const enMail = engine.renderMerchantNotification('en', payload)
      expect(enMail.subject.trim().length).toBeGreaterThan(0)
      expect(enMail.htmlBody).toContain('Sofia Martinez')
      expect(enMail.textBody).toContain('500 pcs solar floodlights')
      expect(enMail.htmlBody).toMatch(/wallet|balance|depleted|free|fallback|top up|recharge/i)
      expect(enMail.textBody).toMatch(/wallet|balance|depleted|free|fallback|top up|recharge/i)
    })

    it('renders WEEKLY_BUSINESS_DIGEST in both zh-CN and en with visit, inquiry, and social attribution metrics', () => {
      const engine = createTransactionalDocsEngine()
      const payload: MerchantNotificationTemplateKind = {
        kind: 'WEEKLY_BUSINESS_DIGEST',
        companyName: 'Lumina Lighting Manufacturing Sdn Bhd',
        digest: makeSampleDigest(),
      }

      for (const locale of BILINGUAL_ADMIN_LOCALES) {
        const mail = engine.renderMerchantNotification(locale, payload)
        expect(mail.subject.trim().length).toBeGreaterThan(0)
        expect(mail.htmlBody).toContain('Lumina Lighting Manufacturing Sdn Bhd')
        expect(mail.textBody).toContain('Lumina Lighting Manufacturing Sdn Bhd')
        expect(mail.htmlBody).toMatch(/1,?280/)
        expect(mail.htmlBody).toContain('42')
        expect(mail.textBody).toContain('42')
      }
    })

    it('escapes untrusted XSS payloads in merchant notification buyerName, inquirySummary, and companyName', () => {
      const engine = createTransactionalDocsEngine()
      const xss = '<script>alert(9)</script><img src=x onerror=hijack()>'

      const inquiryAlert = engine.renderMerchantNotification('en', {
        kind: 'FREE_FALLBACK_INQUIRY_ALERT',
        buyerName: `Buyer ${xss}`,
        inquirySummary: `Summary ${xss}`,
        walletDepleted: true,
      })
      expect(inquiryAlert.htmlBody).not.toMatch(/<script/i)
      expect(inquiryAlert.htmlBody).not.toMatch(/onerror\s*=/i)
      expect(inquiryAlert.htmlBody).toContain('&lt;script&gt;')

      const digestMail = engine.renderMerchantNotification('zh-CN', {
        kind: 'WEEKLY_BUSINESS_DIGEST',
        companyName: `Merchant ${xss}`,
        digest: makeSampleDigest(),
      })
      expect(digestMail.htmlBody).not.toMatch(/<script/i)
      expect(digestMail.htmlBody).not.toMatch(/onerror\s*=/i)
      expect(digestMail.htmlBody).toContain('&lt;script&gt;')
    })
  })

  describe('4. D1 15-locale buyer inquiry receipt rendering (SITE_LOCALES + Arabic RTL)', () => {
    it('renders localized buyer inquiry receipts across all 15 SITE_LOCALES including inquiryReferenceId', () => {
      const engine = createTransactionalDocsEngine()
      expect(SITE_LOCALES).toHaveLength(15)

      const distinctSubjects = new Set<string>()
      for (const locale of SITE_LOCALES) {
        const refId = `INQ-2026-${locale.toUpperCase()}`
        const receipt = engine.renderBuyerInquiryReceipt({
          locale,
          sellerDisplayName: 'Lumina Industrial Lighting',
          buyerName: 'Alex Rivera',
          inquiryReferenceId: refId,
        })

        expect(receipt.subject.trim().length).toBeGreaterThan(0)
        expect(receipt.htmlBody.trim().length).toBeGreaterThan(0)
        expect(receipt.textBody.trim().length).toBeGreaterThan(0)
        expect(receipt.htmlBody).toContain(refId)
        expect(receipt.textBody).toContain(refId)
        expect(receipt.htmlBody).toContain('Lumina Industrial Lighting')
        expect(receipt.htmlBody).toContain('Alex Rivera')

        if (isRtl(locale)) {
          expect(receipt.htmlBody).toContain('dir="rtl"')
        }
        distinctSubjects.add(receipt.subject)
      }

      // Must provide genuine multilingual templates rather than identical English fallback for all 15 locales
      expect(distinctSubjects.size).toBeGreaterThanOrEqual(10)
    })

    it('sets dir="rtl" specifically for Arabic (ar), omits dir="rtl" for LTR locales, and escapes XSS in buyer/seller names', () => {
      const engine = createTransactionalDocsEngine()
      const xssName = '<script>alert(1)</script><img src=x onerror=evil()>'

      const arReceipt = engine.renderBuyerInquiryReceipt({
        locale: 'ar',
        sellerDisplayName: `Lumina ${xssName}`,
        buyerName: `Tariq ${xssName}`,
        inquiryReferenceId: 'INQ-AR-9001',
      })
      expect(arReceipt.htmlBody).toContain('dir="rtl"')
      expect(arReceipt.htmlBody).toContain('INQ-AR-9001')
      expect(arReceipt.htmlBody).not.toMatch(/<script/i)
      expect(arReceipt.htmlBody).not.toMatch(/onerror\s*=/i)
      expect(arReceipt.htmlBody).toContain('&lt;script&gt;')

      const enReceipt = engine.renderBuyerInquiryReceipt({
        locale: 'en',
        sellerDisplayName: 'Lumina Lighting',
        buyerName: 'Jane Doe',
        inquiryReferenceId: 'INQ-EN-9002',
      })
      expect(enReceipt.htmlBody).not.toContain('dir="rtl"')
      expect(enReceipt.htmlBody).toContain('INQ-EN-9002')
    })
  })
})
