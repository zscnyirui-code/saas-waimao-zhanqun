import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import type { IncotermCode } from '@platform/trade-payments'
import { describe, expect, it } from 'vitest'
import {
  formatBigIntMinorAmount,
  type LocalizedTransactionalDocInput,
  type PaymentReceiptRenderInput,
  type RefundConfirmationRenderInput,
  renderPaymentReceiptDocument,
  renderProformaInvoiceDocumentLocalized,
  renderRefundConfirmationDocument,
  renderTransactionalDocLocalized,
  TRANSACTIONAL_DOC_KINDS,
  TRANSACTIONAL_DOC_LOCALES,
  type TransactionalDocKind,
  type TransactionalDocLocale,
} from '../src/receipt-refund-zhtw.ts'

const ALL_INCOTERMS: readonly IncotermCode[] = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF']

// Strict set of Simplified-only Chinese characters (none of these are valid in authentic zh-TW Traditional Chinese).
const SIMPLIFIED_ONLY_HAN_RE =
  /[报单发据确认总计税费说验连结编号卖买货币种贸术语条责进关运险厂装内仅适于办担国当汇账户开银锁伪审览凭证请过联系规与数额实时间执状态处备转划应项维码扫启对讫资严隐门]/u

const INTERNAL_SPEC_CODE_RE = /\b(?:UI-[A-Z]+-\d+|[A-J]\d-\d{2}|BX(?:-\d+)?|PKG-\d+)\b/

function expectAppError(fn: () => unknown, expectedCode: AppError['code']): AppError {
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

function makeReceiptInput(overrides?: Partial<PaymentReceiptRenderInput>): PaymentReceiptRenderInput {
  return {
    receiptNumber: 'RC-2026-0001',
    relatedInvoiceNumber: 'PI-2026-0001',
    sellerLegalName: 'Apex Precision Machinery Sdn Bhd',
    sellerAddress: 'No. 28 Jalan Teknologi 3, Shah Alam, Selangor, Malaysia',
    buyerCompanyName: 'Harbor Industrial Supply Ltd',
    buyerContactName: ' Claire Bennett ',
    currency: 'USD',
    paidAmountMinor: 1_234_567n,
    paymentMethod: 'SWIFT Wire Transfer',
    transactionReference: 'TXN-WIRE-20261217-8891',
    paidAtIso: '2026-12-17T09:30:00.000Z',
    incoterm: 'FOB',
    verificationBaseUrl: 'https://verify.apex-machinery.example.com',
    verificationQrToken: 'qr-token-rc-2026-0001',
    locale: 'en',
    ...overrides,
  }
}

function makeRefundInput(overrides?: Partial<RefundConfirmationRenderInput>): RefundConfirmationRenderInput {
  return {
    refundNumber: 'RF-2026-0001',
    originalReceiptNumber: 'RC-2026-0001',
    relatedInvoiceNumber: 'PI-2026-0001',
    sellerLegalName: 'Apex Precision Machinery Sdn Bhd',
    sellerAddress: 'No. 28 Jalan Teknologi 3, Shah Alam, Selangor, Malaysia',
    buyerCompanyName: 'Harbor Industrial Supply Ltd',
    buyerContactName: 'Claire Bennett',
    currency: 'USD',
    refundAmountMinor: 250_000n,
    originalPaymentMethod: 'Hosted Card Acquiring (Visa **** 4242)',
    refundReference: 'PSP-RF-20261217-3302',
    refundReason: 'Order quantity adjustment agreed prior to shipment',
    refundedAtIso: '2026-12-17T11:15:00.000Z',
    incoterm: 'CIF',
    verificationBaseUrl: 'https://verify.apex-machinery.example.com',
    verificationQrToken: 'qr-token-rf-2026-0001',
    locale: 'en',
    ...overrides,
  }
}

function makeLocalizedInput(docKind: TransactionalDocKind, locale: TransactionalDocLocale): LocalizedTransactionalDocInput {
  if (docKind === 'receipt') {
    return {
      docKind: 'receipt',
      ...makeReceiptInput({ locale }),
    }
  }
  if (docKind === 'refund') {
    return {
      docKind: 'refund',
      ...makeRefundInput({ locale }),
    }
  }
  return {
    docKind,
    documentNumber: docKind === 'quote' ? 'QT-2026-0001' : 'PI-2026-0001',
    version: 1,
    validUntilIso: '2027-01-31T23:59:59.000Z',
    status: 'SENT',
    approvedByUserId: 'owner-user-01',
    nowIso: '2026-12-17T08:00:00.000Z',
    sellerLegalName: 'Apex Precision Machinery Sdn Bhd',
    sellerAddress: 'No. 28 Jalan Teknologi 3, Shah Alam, Selangor, Malaysia',
    buyerCompanyName: 'Harbor Industrial Supply Ltd',
    buyerContactName: 'Claire Bennett',
    currency: 'USD',
    incoterm: 'FOB',
    lines: [
      {
        sku: 'CNC-5AX-PRO',
        description: '5-Axis Milling Spindle Module',
        quantity: 2n,
        unitPriceMinor: 500_000n,
        unit: 'sets',
      },
      {
        sku: 'COOLANT-KIT-A',
        description: 'High-Pressure Coolant Nozzle Kit',
        quantity: 3n,
        unitPriceMinor: 78_189n,
        unit: 'pcs',
      },
    ],
    totalAmountMinor: 1_234_567n,
    beneficiaryBankName: 'HSBC Bank Malaysia Berhad',
    maskedBeneficiaryAccount: 'HSBC-MY ****7741',
    payoutAccountInCooldown: false,
    verificationBaseUrl: 'https://verify.apex-machinery.example.com',
    verificationQrToken: `qr-token-${docKind}-2026-0001`,
    locale,
  }
}

describe('TXDOC-RECEIPT-REFUND-ZHTW transactional documents renderer suite', () => {
  it('1. renders all 12 combinations (en / zh-CN / zh-TW × quote / invoice / receipt / refund) with exact localized titles and SHA-256 digests', () => {
    expect(TRANSACTIONAL_DOC_LOCALES).toEqual(['en', 'zh-CN', 'zh-TW'])
    expect(TRANSACTIONAL_DOC_KINDS).toEqual(['quote', 'invoice', 'receipt', 'refund'])

    const expectedTitles: Readonly<Record<TransactionalDocLocale, Readonly<Record<TransactionalDocKind, string>>>> = {
      en: {
        quote: 'Quotation',
        invoice: 'Proforma Invoice',
        receipt: 'Payment Receipt',
        refund: 'Refund Confirmation',
      },
      'zh-CN': {
        quote: '报价单',
        invoice: '形式发票',
        receipt: '付款收据',
        refund: '退款确认单',
      },
      'zh-TW': {
        quote: '報價單',
        invoice: '形式發票',
        receipt: '付款收據',
        refund: '退款確認單',
      },
    }

    let count = 0
    for (const locale of TRANSACTIONAL_DOC_LOCALES) {
      for (const kind of TRANSACTIONAL_DOC_KINDS) {
        const input = makeLocalizedInput(kind, locale)
        const docA = renderTransactionalDocLocalized(input)
        const docB = renderProformaInvoiceDocumentLocalized(input)
        expect(docB).toStrictEqual(docA)

        expect(docA.docKind).toBe(kind)
        expect(docA.locale).toBe(locale)
        expect(docA.html).toContain(`<html lang="${locale}">`)
        expect(docA.html).toContain(`<h1>${expectedTitles[locale][kind]}</h1>`)
        expect(docA.plainText).toContain(expectedTitles[locale][kind])
        expect(docA.contentSha256).toBe(createHash('sha256').update(docA.html, 'utf8').digest('hex'))
        count++
      }
    }
    expect(count).toBe(12)
  })

  it('2. enforces RC- sequential prefix on renderPaymentReceiptDocument and renders required payment receipt fields', () => {
    const rendered = renderPaymentReceiptDocument(makeReceiptInput({ locale: 'zh-CN' }))

    expect(rendered.docKind).toBe('receipt')
    expect(rendered.documentNumber).toBe('RC-2026-0001')
    expect(rendered.statusBanner).toBe('PAYMENT_RECEIVED')
    expect(rendered.formattedTotalMajor).toBe('12,345.67')
    expect(rendered.verificationUrl).toBe('https://verify.apex-machinery.example.com/_api/invoice-verify/qr-token-rc-2026-0001')

    for (const out of [rendered.html, rendered.plainText]) {
      expect(out).toContain('Apex Precision Machinery Sdn Bhd')
      expect(out).toContain('RC-2026-0001')
      expect(out).toContain('PI-2026-0001')
      expect(out).toContain('USD 12,345.67')
      expect(out).toContain('SWIFT Wire Transfer')
      expect(out).toContain('TXN-WIRE-20261217-8891')
      expect(out).toContain('https://verify.apex-machinery.example.com/_api/invoice-verify/qr-token-rc-2026-0001')
    }

    for (const badPrefix of ['PI-2026-0001', 'QT-2026-0001', 'RF-2026-0001', 'rc-2026-0001', 'RC-', '', 'RC-2026 0001', 'RC-<script>']) {
      expectAppError(() => renderPaymentReceiptDocument(makeReceiptInput({ receiptNumber: badPrefix })), 'invalid_input')
    }
  })

  it('3. enforces RF- sequential prefix and original RC- receipt reference on renderRefundConfirmationDocument', () => {
    const rendered = renderRefundConfirmationDocument(makeRefundInput({ locale: 'zh-TW' }))

    expect(rendered.docKind).toBe('refund')
    expect(rendered.documentNumber).toBe('RF-2026-0001')
    expect(rendered.statusBanner).toBe('REFUND_CONFIRMED')
    expect(rendered.formattedTotalMajor).toBe('2,500.00')
    expect(rendered.verificationUrl).toBe('https://verify.apex-machinery.example.com/_api/invoice-verify/qr-token-rf-2026-0001')

    for (const out of [rendered.html, rendered.plainText]) {
      expect(out).toContain('Apex Precision Machinery Sdn Bhd')
      expect(out).toContain('RF-2026-0001')
      expect(out).toContain('RC-2026-0001')
      expect(out).toContain('USD 2,500.00')
      expect(out).toContain('原路退回')
      expect(out).toContain('Order quantity adjustment agreed prior to shipment')
      expect(out).toContain('https://verify.apex-machinery.example.com/_api/invoice-verify/qr-token-rf-2026-0001')
    }

    for (const badRefundNo of ['RC-2026-0001', 'PI-2026-0001', 'QT-2026-0001', 'rf-2026-0001', 'RF-', '', 'RF-2026/01']) {
      expectAppError(() => renderRefundConfirmationDocument(makeRefundInput({ refundNumber: badRefundNo })), 'invalid_input')
    }
    for (const badOriginalRc of ['PI-2026-0001', 'RF-2026-0001', 'rc-2026-0001', 'RC-', '']) {
      expectAppError(() => renderRefundConfirmationDocument(makeRefundInput({ originalReceiptNumber: badOriginalRc })), 'invalid_input')
    }
  })

  it('4. enforces QT- and PI- prefixes on quote/invoice, supports draft beneficiary masking, and blocks 24h payout cooldown', () => {
    const quoteInput = makeLocalizedInput('quote', 'zh-TW')
    if (quoteInput.docKind !== 'quote') throw new Error('unexpected kind')

    expectAppError(() => renderTransactionalDocLocalized({ ...quoteInput, documentNumber: 'PI-2026-0001' }), 'invalid_input')

    const invoiceInput = makeLocalizedInput('invoice', 'zh-TW')
    if (invoiceInput.docKind !== 'invoice') throw new Error('unexpected kind')

    expectAppError(() => renderTransactionalDocLocalized({ ...invoiceInput, documentNumber: 'QT-2026-0001' }), 'invalid_input')

    const v2Invoice = renderTransactionalDocLocalized({ ...invoiceInput, version: 2 })
    expect(v2Invoice.documentNumber).toBe('PI-2026-0001-v2')

    const draftTw = renderTransactionalDocLocalized({
      ...invoiceInput,
      status: 'DRAFT',
      approvedByUserId: null,
      maskedBeneficiaryAccount: 'SECRET-WIRE-****9999',
    })
    expect(draftTw.statusBanner).toBe('DRAFT_NOT_VALID_FOR_PAYMENT')
    expect(draftTw.html).not.toContain('SECRET-WIRE-****9999')
    expect(draftTw.plainText).not.toContain('SECRET-WIRE-****9999')

    expectAppError(
      () =>
        renderTransactionalDocLocalized({
          ...invoiceInput,
          status: 'SENT',
          approvedByUserId: 'owner-user-01',
          payoutAccountInCooldown: true,
        }),
      'precondition_failed',
    )
  })

  it('5. formats lossless BigInt minor amounts with thousands separators across 0/2/3-decimal currencies and beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatBigIntMinorAmount(1_234_567n, 'USD')).toBe('12,345.67')
    expect(formatBigIntMinorAmount(5n, 'USD')).toBe('0.05')
    expect(formatBigIntMinorAmount(0n, 'USD')).toBe('0.00')
    expect(formatBigIntMinorAmount(125_000n, 'JPY')).toBe('125,000')
    expect(formatBigIntMinorAmount(9_876_543n, 'VND')).toBe('9,876,543')
    expect(formatBigIntMinorAmount(1_234_567n, 'KWD')).toBe('1,234.567')

    // Far beyond Number.MAX_SAFE_INTEGER (9_007_199_254_740_991): float math would corrupt low digits!
    const hugeMinor = 987_654_321_098_765_432_109_87n
    expect(formatBigIntMinorAmount(hugeMinor, 'USD')).toBe('987,654,321,098,765,432,109.87')
    expect(formatBigIntMinorAmount(99_999_999_999_999_999_989n, 'USD')).toBe('999,999,999,999,999,999.89')

    const hugeReceipt = renderPaymentReceiptDocument(
      makeReceiptInput({
        paidAmountMinor: 99_999_999_999_999_999_989n,
        currency: 'USD',
      }),
    )
    expect(hugeReceipt.formattedTotalMajor).toBe('999,999,999,999,999,999.89')
    expect(hugeReceipt.html).toContain('USD 999,999,999,999,999,999.89')

    // Reject float numbers, non-integer strings, invalid currencies, and non-positive receipt/refund amounts
    expectAppError(() => formatBigIntMinorAmount(12.34, 'USD'), 'invalid_input')
    expectAppError(() => formatBigIntMinorAmount(Number.NaN, 'USD'), 'invalid_input')
    expectAppError(() => formatBigIntMinorAmount('123.45', 'USD'), 'invalid_input')
    expectAppError(() => formatBigIntMinorAmount(100n, 'usd'), 'invalid_input')
    expectAppError(() => renderPaymentReceiptDocument(makeReceiptInput({ paidAmountMinor: 0n })), 'invalid_input')
    expectAppError(() => renderPaymentReceiptDocument(makeReceiptInput({ paidAmountMinor: -500n })), 'invalid_input')
    expectAppError(() => renderRefundConfirmationDocument(makeRefundInput({ refundAmountMinor: 0n })), 'invalid_input')
    expectAppError(() => renderRefundConfirmationDocument(makeRefundInput({ refundAmountMinor: -100n })), 'invalid_input')
  })

  it('6. computes BigInt line-item subtotals accurately and rejects mismatched quote or receipt totals', () => {
    const bigUnit = 30_000_000_000_000_000_001n
    const quoteDoc = renderTransactionalDocLocalized({
      docKind: 'quote',
      documentNumber: 'QT-2026-8888',
      validUntilIso: '2027-02-01T00:00:00.000Z',
      status: 'SENT',
      approvedByUserId: 'owner-1',
      nowIso: '2026-12-17T00:00:00.000Z',
      sellerLegalName: 'Apex Precision Machinery Sdn Bhd',
      sellerAddress: 'Selangor, Malaysia',
      buyerCompanyName: 'Harbor Industrial Supply Ltd',
      buyerContactName: 'Claire Bennett',
      currency: 'USD',
      incoterm: 'EXW',
      lines: [
        {
          sku: 'MEGA-LINE-01',
          description: 'Turnkey Plant Equipment Batch',
          quantity: 3n,
          unitPriceMinor: bigUnit,
        },
      ],
      totalAmountMinor: 90_000_000_000_000_000_003n,
      beneficiaryBankName: 'HSBC Bank Malaysia Berhad',
      maskedBeneficiaryAccount: 'HSBC-MY ****7741',
      verificationBaseUrl: 'https://verify.apex-machinery.example.com',
      verificationQrToken: 'qr-token-mega-01',
      locale: 'en',
    })
    expect(quoteDoc.formattedTotalMajor).toBe('900,000,000,000,000,000.03')
    expect(quoteDoc.html).toContain('USD 900,000,000,000,000,000.03')

    expectAppError(
      () =>
        renderPaymentReceiptDocument(
          makeReceiptInput({
            paidAmountMinor: 50_000n,
            lines: [{ sku: 'DEPOSIT-30', description: '30% Deposit', quantity: 1, unitPriceMinor: 49_999n }],
          }),
        ),
      'invalid_input',
    )
  })

  it('7. renders platform verification QR URL and strictly Incoterm-based tax responsibility hints without fabricated tax rates', () => {
    for (const term of ALL_INCOTERMS) {
      for (const locale of TRANSACTIONAL_DOC_LOCALES) {
        const receipt = renderPaymentReceiptDocument(
          makeReceiptInput({
            incoterm: term,
            locale,
            verificationBaseUrl: 'https://verify.apex-machinery.example.com/',
            verificationQrToken: 'token/2026+rc#1',
          }),
        )
        expect(receipt.verificationUrl).toBe('https://verify.apex-machinery.example.com/_api/invoice-verify/token%2F2026%2Brc%231')
        expect(receipt.html).toContain(receipt.verificationUrl)
        expect(receipt.html).toContain(term)
        // Must never fabricate statutory tax rates (e.g., "13% VAT", "6% SST")
        expect(receipt.plainText).not.toMatch(/\d+(?:\.\d+)?%\s*(?:VAT|GST|SST|tax|税)/i)
        if (locale === 'en') {
          expect(receipt.plainText).toMatch(/platform.*does not calculate import duties/i)
        } else if (locale === 'zh-CN') {
          expect(receipt.plainText).toContain('平台不代算进口税费')
        } else {
          expect(receipt.plainText).toContain('平台不代算進口稅費')
        }
      }
    }
  })

  it('8. uses authentic zh-TW Traditional Chinese labels and leaks zero Simplified-only Chinese characters across all 4 doc kinds and 11 Incoterms', () => {
    const requiredTwPhrases: Readonly<Record<TransactionalDocKind, readonly string[]>> = {
      quote: ['報價單', '總計', '稅費說明', '核驗連結'],
      invoice: ['形式發票', '總計', '稅費說明', '核驗連結'],
      receipt: ['付款收據', '總計', '稅費說明', '核驗連結'],
      refund: ['退款確認單', '總計', '稅費說明', '核驗連結', '原路退回說明'],
    }

    for (const kind of TRANSACTIONAL_DOC_KINDS) {
      const rendered = renderTransactionalDocLocalized(makeLocalizedInput(kind, 'zh-TW'))
      for (const phrase of requiredTwPhrases[kind]) {
        expect(rendered.html).toContain(phrase)
        expect(rendered.plainText).toContain(phrase)
      }
      expect(rendered.html).not.toMatch(SIMPLIFIED_ONLY_HAN_RE)
      expect(rendered.plainText).not.toMatch(SIMPLIFIED_ONLY_HAN_RE)
    }

    for (const term of ALL_INCOTERMS) {
      const twReceipt = renderPaymentReceiptDocument(makeReceiptInput({ locale: 'zh-TW', incoterm: term }))
      const twRefund = renderRefundConfirmationDocument(makeRefundInput({ locale: 'zh-TW', incoterm: term }))
      expect(twReceipt.html).not.toMatch(SIMPLIFIED_ONLY_HAN_RE)
      expect(twReceipt.plainText).not.toMatch(SIMPLIFIED_ONLY_HAN_RE)
      expect(twRefund.html).not.toMatch(SIMPLIFIED_ONLY_HAN_RE)
      expect(twRefund.plainText).not.toMatch(SIMPLIFIED_ONLY_HAN_RE)
    }
  })

  it('9. strictly escapes <script>, onerror=, onload=, and javascript: payloads across all dynamic fields', () => {
    const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1) onload=\'alert(2)\'> javascript:alert(3)'

    const receipt = renderPaymentReceiptDocument(
      makeReceiptInput({
        sellerLegalName: `Seller ${xssPayload}`,
        sellerAddress: `Addr ${xssPayload}`,
        buyerCompanyName: `Buyer ${xssPayload}`,
        buyerContactName: `Attn ${xssPayload}`,
        paymentMethod: `Wire ${xssPayload}`,
        transactionReference: `Ref ${xssPayload}`,
        notes: `Note ${xssPayload}`,
        taxResponsibilityHint: `CustomHint ${xssPayload}`,
        lines: [
          {
            sku: `SKU-${xssPayload}`,
            description: `Item ${xssPayload}`,
            quantity: 1,
            unitPriceMinor: 1_234_567n,
          },
        ],
      }),
    )

    const refund = renderRefundConfirmationDocument(
      makeRefundInput({
        sellerLegalName: `Seller ${xssPayload}`,
        buyerCompanyName: `Buyer ${xssPayload}`,
        originalPaymentMethod: `Card ${xssPayload}`,
        refundReference: `Ref ${xssPayload}`,
        refundReason: `Reason ${xssPayload}`,
        notes: `Note ${xssPayload}`,
      }),
    )

    for (const html of [receipt.html, refund.html]) {
      expect(html).not.toContain('<script>')
      expect(html).not.toContain('</script>')
      expect(html).not.toContain('<img ')
      expect(html).not.toContain('onerror=')
      expect(html).not.toContain('onload=')
      expect(html).not.toMatch(/href\s*=\s*["']?\s*javascript:/i)
      expect(html).toContain('&lt;script&gt;')
      expect(html).toContain('onerror&#61;')
    }
  })

  it('10. blocks unsafe javascript:, data:, vbscript:, or malformed verificationBaseUrl inputs', () => {
    for (const unsafeUrl of [
      'javascript:alert(1)',
      '  JaVaScRiPt:alert(document.cookie)//',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'ftp://files.example.com',
      'not-a-valid-url',
      '',
    ]) {
      expectAppError(() => renderPaymentReceiptDocument(makeReceiptInput({ verificationBaseUrl: unsafeUrl })), 'invalid_input')
      expectAppError(() => renderRefundConfirmationDocument(makeRefundInput({ verificationBaseUrl: unsafeUrl })), 'invalid_input')
    }
  })

  it('11. renders semantic HTML (<main>, <table> with <caption> and <th scope="col">, Tokens v2 CSS variables, @media print) with zero internal spec codes', () => {
    for (const locale of TRANSACTIONAL_DOC_LOCALES) {
      for (const kind of TRANSACTIONAL_DOC_KINDS) {
        const rendered = renderTransactionalDocLocalized(makeLocalizedInput(kind, locale))
        expect(rendered.html).toContain('<main ')
        expect(rendered.html).toContain('<table>')
        expect(rendered.html).toMatch(/<caption id="[^"]+">/)
        expect(rendered.html).toContain('<th scope="col">')
        expect(rendered.html).toContain('role="region"')
        expect(rendered.html).toContain('aria-labelledby=')
        expect(rendered.html).toContain('var(--color-')
        expect(rendered.html).toContain('@media print')
        expect(rendered.html).not.toMatch(INTERNAL_SPEC_CODE_RE)
        expect(rendered.plainText).not.toMatch(INTERNAL_SPEC_CODE_RE)
      }
    }
  })
})
