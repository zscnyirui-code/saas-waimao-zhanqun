// E1 报价单与形式发票（Proforma Invoice）渲染器：遵循 responsive-table 与 @media print，支持中英双语、防诈骗冷静期阻断及草稿汇款信息屏蔽。

import { createHash } from 'node:crypto'
import { AppError, safeInt } from '@platform/core'
import { buildInvoiceVerificationUrl, computeLineSubtotalMinor, escapeHtml, formatIntegerWithCommas, formatMinorUnitsMajor } from './sanitize.ts'
import type { ProformaInvoiceRenderInput, RenderedProformaDocument } from './types.ts'

interface ProformaLabels {
  readonly docTitle: string
  readonly captionTitle: string
  readonly docNumberLabel: string
  readonly versionLabel: string
  readonly validUntilLabel: string
  readonly currencyLabel: string
  readonly incotermLabel: string
  readonly sellerSectionTitle: string
  readonly buyerSectionTitle: string
  readonly contactLabel: string
  readonly colSku: string
  readonly colDescription: string
  readonly colQuantity: string
  readonly colUnitPrice: string
  readonly colSubtotal: string
  readonly grandTotalLabel: string
  readonly taxNoticeTitle: string
  readonly paymentSectionTitle: string
  readonly bankNameLabel: string
  readonly beneficiaryAccountLabel: string
  readonly verificationTitle: string
  readonly verificationHint: string
  readonly bannerOfficial: string
  readonly bannerDraft: string
  readonly bannerExpired: string
  readonly draftAccountHiddenNotice: string
}

const LABELS_BY_LOCALE: Readonly<Record<'en' | 'zh-CN', ProformaLabels>> = {
  en: {
    docTitle: 'Proforma Invoice / Quotation',
    captionTitle: 'Proforma Invoice Line Items',
    docNumberLabel: 'Document No.',
    versionLabel: 'Version',
    validUntilLabel: 'Valid Until',
    currencyLabel: 'Currency',
    incotermLabel: 'Incoterm',
    sellerSectionTitle: 'Seller / Exporter',
    buyerSectionTitle: 'Buyer / Consignee',
    contactLabel: 'Attn',
    colSku: 'SKU',
    colDescription: 'Description',
    colQuantity: 'Qty',
    colUnitPrice: 'Unit Price',
    colSubtotal: 'Amount',
    grandTotalLabel: 'Total Amount',
    taxNoticeTitle: 'Trade Terms & Tax Responsibility',
    paymentSectionTitle: 'Beneficiary Remittance Instructions',
    bankNameLabel: 'Beneficiary Bank',
    beneficiaryAccountLabel: 'Beneficiary Account (Locked)',
    verificationTitle: 'Anti-Fraud Beneficiary Verification',
    verificationHint: 'Before remitting funds, verify the beneficiary account via the official verification URL:',
    bannerOfficial: 'OFFICIAL ACTIVE PROFORMA INVOICE',
    bannerDraft: 'DRAFT — NOT VALID FOR PAYMENT / DO NOT PAY',
    bannerExpired: 'EXPIRED QUOTE — DO NOT PAY WITHOUT SELLER RENEWAL',
    draftAccountHiddenNotice: 'Draft preview only (not valid for payment). Wire beneficiary account details are hidden until owner/finance approval.',
  },
  'zh-CN': {
    docTitle: '形式发票 / 报价单（Proforma Invoice）',
    captionTitle: '形式发票商品明细表',
    docNumberLabel: '单据编号',
    versionLabel: '版本',
    validUntilLabel: '有效期至',
    currencyLabel: '结算币种',
    incotermLabel: '贸易术语',
    sellerSectionTitle: '卖方 / 出口商',
    buyerSectionTitle: '买方 / 收货人',
    contactLabel: '联系人',
    colSku: '商品编码 (SKU)',
    colDescription: '规格与品名描述',
    colQuantity: '数量',
    colUnitPrice: '单价',
    colSubtotal: '小计金额',
    grandTotalLabel: '合计总金额',
    taxNoticeTitle: '贸易条款与税费责任提示',
    paymentSectionTitle: '锁定收款账户指引',
    bankNameLabel: '收款开户行',
    beneficiaryAccountLabel: '锁定收款账号',
    verificationTitle: '防篡改收款账户核验',
    verificationHint: '汇款前请务必通过以下官方防伪核验链接核对收款账户尾号：',
    bannerOfficial: '正式生效单据（已审核锁定收款户）',
    bannerDraft: '草稿预览 — 不可作为付款凭证，请勿付款',
    bannerExpired: '报价单已过期 — 请勿直接付款，请联系卖方重新确认报价',
    draftAccountHiddenNotice: '当前单据为未批准草稿，不可作为付款依据；正式审核通过前已隐藏汇款账号信息。',
  },
}

// 仅匹配报价服务的默认提示；不根据术语代码单独覆盖商户自定义文字。
function buyerImportHint(code: ProformaInvoiceRenderInput['quote']['incoterm']) {
  const waterOnly = code === 'FAS' || code === 'CFR'
  return {
    source: `${code}${waterOnly ? '（仅适用于海运或内河运输）' : ''}：一般由卖方办理出口清关，买方办理进口清关并承担适用的进口关税。平台不代算进口税费。`,
    en: `${code}${waterOnly ? ' (sea or inland waterway transport only)' : ''}: In general, the seller handles export clearance. The buyer handles import clearance and pays any applicable import duties. The platform does not calculate import duties or taxes.`,
  }
}

// Match the exact quote-service wording, not just the term. Custom or revised text must survive verbatim.
const DEFAULT_TAX_HINTS: Readonly<Record<ProformaInvoiceRenderInput['quote']['incoterm'], { source: string; en: string }>> = {
  FCA: buyerImportHint('FCA'),
  CPT: buyerImportHint('CPT'),
  CIP: buyerImportHint('CIP'),
  DPU: buyerImportHint('DPU'),
  FAS: buyerImportHint('FAS'),
  CFR: buyerImportHint('CFR'),
  EXW: {
    source: 'EXW（工厂交货）：买家承担全部出口清关、国际运输及目的国进口关税与税费；平台不代算进口税费。',
    en: 'EXW (Ex Works): The buyer is responsible for all export customs clearance, international transport, and import duties and taxes in the destination country. The platform does not calculate import duties or taxes.',
  },
  FOB: {
    source: 'FOB（装运港船上交货）：卖家承担装运前出口清关及装船费用，买家承担海运费及目的国进口关税与税费；平台不代算进口税费。',
    en: 'FOB (Free On Board): The seller handles export customs clearance before shipment and pays for loading. The buyer pays for ocean freight and import duties and taxes in the destination country. The platform does not calculate import duties or taxes.',
  },
  CIF: {
    source: 'CIF（成本加保险费加运费）：卖家承担运费与保险至目的港，买家承担目的港清关、进口关税及当地税费；平台不代算进口税费。',
    en: 'CIF (Cost, Insurance and Freight): The seller pays for freight and insurance to the destination port. The buyer is responsible for customs clearance at that port, import duties, and local taxes. The platform does not calculate import duties or taxes.',
  },
  DAP: {
    source: 'DAP（目的地交货）：卖家承担运至指定目的地的运费与风险，买家承担目的国进口清关、进口关税及当地税费；平台不代算进口税费。',
    en: 'DAP (Delivered at Place): The seller bears the freight costs and risk of transport to the named destination. The buyer is responsible for import customs clearance, import duties, and local taxes in the destination country. The platform does not calculate import duties or taxes.',
  },
  DDP: {
    source: 'DDP（完税后交货）：卖家承担运至指定目的地并完成目的国进口清关、进口关税与税费的责任；平台仅汇总货款，不代算进口税费。',
    en: 'DDP (Delivered Duty Paid): The seller is responsible for delivery to the named destination, import customs clearance, and import duties and taxes in the destination country. The platform only totals the price of the goods and does not calculate import duties or taxes.',
  },
}

function resolveStatusBanner(quote: ProformaInvoiceRenderInput['quote'], nowIso: string | undefined): RenderedProformaDocument['statusBanner'] {
  if (quote.status === 'DRAFT' || !quote.approvedByUserId) {
    return 'DRAFT_NOT_VALID_FOR_PAYMENT'
  }
  if (quote.status === 'EXPIRED' || quote.status === 'SUPERSEDED') {
    return 'EXPIRED_QUOTE'
  }
  const referenceNowMs = Date.parse(nowIso ?? new Date().toISOString())
  const validUntilMs = Date.parse(quote.validUntilIso)
  const atOfferDeadline = (quote.status === 'SENT' || quote.status === 'VIEWED') && validUntilMs === referenceNowMs
  if (Number.isFinite(referenceNowMs) && Number.isFinite(validUntilMs) && (validUntilMs < referenceNowMs || atOfferDeadline)) {
    return 'EXPIRED_QUOTE'
  }
  return 'OFFICIAL_ACTIVE'
}

function formatLineQuantity({ quantity, unit }: ProformaInvoiceRenderInput['quote']['lines'][number]): string {
  const count = formatIntegerWithCommas(quantity)
  if (unit === undefined || unit === null) return count
  // Snapshots can also be supplied directly. A unit must stay on its own item's line.
  if (typeof unit !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(unit)) {
    throw new AppError('invalid_input', 'quote line unit must be single-line text')
  }
  return `${count} ${unit}`
}

export function renderProformaInvoiceDocument(input: ProformaInvoiceRenderInput): RenderedProformaDocument {
  const { quote } = input
  const statusBanner = resolveStatusBanner(quote, input.nowIso)

  if (input.payoutAccountInCooldown === true && statusBanner !== 'DRAFT_NOT_VALID_FOR_PAYMENT') {
    throw new AppError('precondition_failed', 'payout account is in 24h security cooling-off period')
  }

  if (statusBanner !== 'DRAFT_NOT_VALID_FOR_PAYMENT' && quote.lines.length === 0) {
    throw new AppError('invalid_input', 'approved quote must contain at least one line item')
  }

  // The approved total is authoritative: verify it, never reprice it for display.
  const invoiceLines = quote.lines.map((line) => ({
    line,
    subtotalMinor: computeLineSubtotalMinor(line.quantity, line.unitPriceMinor),
  }))
  const sumMinor = invoiceLines.reduce((sum, { subtotalMinor }) => sum + BigInt(subtotalMinor), 0n)
  if (safeInt(sumMinor, 'lineItemsTotalMinor') !== safeInt(quote.totalAmountMinor, 'totalAmountMinor')) {
    throw new AppError('invalid_input', 'quote total does not match its line subtotals')
  }

  const labels = LABELS_BY_LOCALE[input.locale]
  const documentNumber = quote.version > 1 ? `${quote.quoteNumber}-v${quote.version}` : quote.quoteNumber
  const verificationUrl = buildInvoiceVerificationUrl(input.verificationBaseUrl, quote.verificationQrToken)

  const bannerText =
    statusBanner === 'OFFICIAL_ACTIVE' ? labels.bannerOfficial : statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT' ? labels.bannerDraft : labels.bannerExpired

  const totalFormatted = `${quote.currency} ${formatMinorUnitsMajor(quote.totalAmountMinor, quote.currency)}`

  const safeDocNumber = escapeHtml(documentNumber)
  const safeCurrency = escapeHtml(quote.currency)
  let normalizedIncotermPlace: string | undefined
  if (quote.incotermPlace !== undefined) {
    if (typeof quote.incotermPlace !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(quote.incotermPlace)) {
      throw new AppError('invalid_input', 'quote incotermPlace must be single-line text')
    }
    const trimmedPlace = quote.incotermPlace.trim()
    const cpLen = [...trimmedPlace].length
    if (cpLen < 1 || cpLen > 200) {
      throw new AppError('invalid_input', 'quote incotermPlace must be 1..200 characters')
    }
    normalizedIncotermPlace = trimmedPlace
  }
  const incotermWithPlace = normalizedIncotermPlace ? `${quote.incoterm} ${normalizedIncotermPlace}` : quote.incoterm
  const safeIncoterm = escapeHtml(quote.incoterm)
  const safeIncotermWithPlace = escapeHtml(incotermWithPlace)
  const safeValidUntil = escapeHtml(quote.validUntilIso)
  const safeSellerName = escapeHtml(input.sellerLegalName)
  const safeSellerAddress = escapeHtml(input.sellerAddress)
  const safeBuyerCompany = escapeHtml(input.buyerCompanyName)
  const safeBuyerContact = escapeHtml(input.buyerContactName)
  const defaultHint = DEFAULT_TAX_HINTS[quote.incoterm]
  const taxHint = input.locale === 'en' && defaultHint && quote.taxResponsibilityHint === defaultHint.source ? defaultHint.en : quote.taxResponsibilityHint
  const safeTaxHint = escapeHtml(taxHint)
  const safeVerificationUrl = escapeHtml(verificationUrl)
  const safeTotalFormatted = escapeHtml(totalFormatted)

  const tableRowsHtml = invoiceLines
    .map(({ line, subtotalMinor }) => {
      const unitFormatted = `${quote.currency} ${formatMinorUnitsMajor(line.unitPriceMinor, quote.currency)}`
      const subtotalFormatted = `${quote.currency} ${formatMinorUnitsMajor(subtotalMinor, quote.currency)}`
      const qtyFormatted = formatLineQuantity(line)
      return [
        '          <tr>',
        `            <th scope="row">${escapeHtml(line.sku)}</th>`,
        `            <td>${escapeHtml(line.description)}</td>`,
        `            <td class="num">${escapeHtml(qtyFormatted)}</td>`,
        `            <td class="num">${escapeHtml(unitFormatted)}</td>`,
        `            <td class="num">${escapeHtml(subtotalFormatted)}</td>`,
        '          </tr>',
      ].join('\n')
    })
    .join('\n')

  const paymentSectionHtml =
    statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT'
      ? [
          '    <section class="payment-box payment-draft-blocked">',
          `      <h2>${escapeHtml(labels.paymentSectionTitle)}</h2>`,
          `      <p class="warning-note">${escapeHtml(labels.draftAccountHiddenNotice)}</p>`,
          '    </section>',
        ].join('\n')
      : [
          '    <section class="payment-box">',
          `      <h2>${escapeHtml(labels.paymentSectionTitle)}</h2>`,
          `      <p><strong>${escapeHtml(labels.bankNameLabel)}:</strong> ${escapeHtml(input.beneficiaryBankName)}</p>`,
          `      <p><strong>${escapeHtml(labels.beneficiaryAccountLabel)}:</strong> ${escapeHtml(input.maskedBeneficiaryAccount)}</p>`,
          `      <p><strong>${escapeHtml(labels.verificationTitle)}:</strong> ${escapeHtml(labels.verificationHint)} <a href="${safeVerificationUrl}">${safeVerificationUrl}</a></p>`,
          '    </section>',
        ].join('\n')

  const captionId = 'proforma-line-items-caption'
  const bannerModifier =
    statusBanner === 'OFFICIAL_ACTIVE' ? 'status-active' : statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT' ? 'status-draft' : 'status-expired'

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(input.locale)}">`,
    '<head>',
    '  <meta charset="utf-8">',
    `  <title>${escapeHtml(labels.docTitle)} - ${safeDocNumber}</title>`,
    '  <style>',
    '    .pi-doc { font-family: system-ui, -apple-system, sans-serif; color: #111827; max-inline-size: 960px; margin-inline: auto; padding: 1.5rem; line-height: 1.5; }',
    '    .status-banner { padding: 0.75rem 1rem; margin-block-end: 1.25rem; font-weight: 700; border-radius: 0.375rem; }',
    '    .status-active { background: #ecfdf5; color: #065f46; border: 1px solid #10b981; }',
    '    .status-draft { background: #fef2f2; color: #991b1b; border: 2px solid #dc2626; }',
    '    .status-expired { background: #fffbeb; color: #92400e; border: 2px solid #f59e0b; }',
    '    .parties-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1rem; margin-block: 1rem; }',
    '    .party-card, .payment-box, .tax-box { border: 1px solid #d1d5db; border-radius: 0.375rem; padding: 1rem; margin-block-end: 1rem; }',
    '    .table-wrapper { overflow: auto; max-inline-size: 100%; max-block-size: min(560px, 80vh); container-type: inline-size; margin-block: 1rem; border: 1px solid #d1d5db; }',
    '    table { inline-size: 100%; border-collapse: separate; border-spacing: 0; }',
    '    caption { text-align: start; font-weight: 600; padding: 0.75rem; background: #f9fafb; }',
    '    thead { position: sticky; inset-block-start: 0; z-index: 1; background: #f3f4f6; }',
    '    th, td { padding: 0.625rem 0.75rem; border-block-end: 1px solid #e5e7eb; text-align: start; white-space: nowrap; }',
    '    tbody th { position: sticky; inset-inline-start: 0; background: #ffffff; font-weight: 600; }',
    '    .num { text-align: end; font-variant-numeric: tabular-nums; }',
    '    .grand-total { font-size: 1.125rem; font-weight: 700; text-align: end; margin-block: 0.75rem; }',
    '    @container (width < 600px) {',
    '      table, thead, tbody, tr, th, td { display: block; white-space: normal; }',
    '      thead { display: none; }',
    '      tr { margin-block-end: 1rem; border: 1px solid #d1d5db; }',
    '      tbody th { position: sticky; inset-block-start: 0; z-index: 2; background: #f3f4f6; }',
    `      table { --label-2: "${escapeHtml(labels.colDescription)}"; --label-3: "${escapeHtml(labels.colQuantity)}"; --label-4: "${escapeHtml(labels.colUnitPrice)}"; --label-5: "${escapeHtml(labels.colSubtotal)}"; }`,
    '      td:nth-child(2)::before { content: var(--label-2) ": "; font-weight: 600; }',
    '      td:nth-child(3)::before { content: var(--label-3) ": "; font-weight: 600; }',
    '      td:nth-child(4)::before { content: var(--label-4) ": "; font-weight: 600; }',
    '      td:nth-child(5)::before { content: var(--label-5) ": "; font-weight: 600; }',
    '    }',
    '    @media print {',
    '      .pi-doc { max-inline-size: 100%; padding: 0; }',
    '      .table-wrapper { overflow: visible; max-block-size: none; border: none; }',
    '      thead, tbody th { position: static; }',
    '      tr, .party-card, .payment-box, .tax-box { break-inside: avoid; }',
    '    }',
    '  </style>',
    '</head>',
    '<body>',
    '  <main class="pi-doc">',
    `    <div class="status-banner ${bannerModifier}">${escapeHtml(bannerText)}</div>`,
    '    <header>',
    `      <h1>${escapeHtml(labels.docTitle)}</h1>`,
    `      <p><strong>${escapeHtml(labels.docNumberLabel)}:</strong> ${safeDocNumber} | <strong>${escapeHtml(labels.versionLabel)}:</strong> v${quote.version} | <strong>${escapeHtml(labels.currencyLabel)}:</strong> ${safeCurrency} | <strong>${escapeHtml(labels.incotermLabel)}:</strong> ${safeIncotermWithPlace} | <strong>${escapeHtml(labels.validUntilLabel)}:</strong> ${safeValidUntil}</p>`,
    '    </header>',
    '    <div class="parties-grid">',
    '      <section class="party-card">',
    `        <h2>${escapeHtml(labels.sellerSectionTitle)}</h2>`,
    `        <p><strong>${safeSellerName}</strong></p>`,
    `        <p>${safeSellerAddress}</p>`,
    '      </section>',
    '      <section class="party-card">',
    `        <h2>${escapeHtml(labels.buyerSectionTitle)}</h2>`,
    `        <p><strong>${safeBuyerCompany}</strong></p>`,
    `        <p>${escapeHtml(labels.contactLabel)}: ${safeBuyerContact}</p>`,
    '      </section>',
    '    </div>',
    `    <div tabindex="0" role="region" aria-labelledby="${captionId}" class="table-wrapper">`,
    '      <table>',
    `        <caption id="${captionId}">${escapeHtml(labels.captionTitle)} (${safeDocNumber})</caption>`,
    '        <thead>',
    '          <tr>',
    `            <th scope="col">${escapeHtml(labels.colSku)}</th>`,
    `            <th scope="col">${escapeHtml(labels.colDescription)}</th>`,
    `            <th scope="col" class="num">${escapeHtml(labels.colQuantity)}</th>`,
    `            <th scope="col" class="num">${escapeHtml(labels.colUnitPrice)}</th>`,
    `            <th scope="col" class="num">${escapeHtml(labels.colSubtotal)}</th>`,
    '          </tr>',
    '        </thead>',
    '        <tbody>',
    tableRowsHtml,
    '        </tbody>',
    '      </table>',
    '    </div>',
    `    <p class="grand-total">${escapeHtml(labels.grandTotalLabel)}: ${safeTotalFormatted}</p>`,
    '    <section class="tax-box">',
    `      <h2>${escapeHtml(labels.taxNoticeTitle)} (${safeIncoterm})</h2>`,
    `      <p>${safeTaxHint}</p>`,
    '    </section>',
    paymentSectionHtml,
    '  </main>',
    '</body>',
    '</html>',
  ].join('\n')

  const plainLines = invoiceLines.map(({ line, subtotalMinor }, idx) => {
    const unitFormatted = `${quote.currency} ${formatMinorUnitsMajor(line.unitPriceMinor, quote.currency)}`
    const subtotalFormatted = `${quote.currency} ${formatMinorUnitsMajor(subtotalMinor, quote.currency)}`
    const qtyFormatted = formatLineQuantity(line)
    return `${idx + 1}. [${line.sku}] ${line.description} | ${labels.colQuantity}: ${qtyFormatted} | ${labels.colUnitPrice}: ${unitFormatted} | ${labels.colSubtotal}: ${subtotalFormatted}`
  })

  const plainPaymentLines =
    statusBanner === 'DRAFT_NOT_VALID_FOR_PAYMENT'
      ? [`${labels.paymentSectionTitle}:`, labels.draftAccountHiddenNotice]
      : [
          `${labels.paymentSectionTitle}:`,
          `${labels.bankNameLabel}: ${input.beneficiaryBankName}`,
          `${labels.beneficiaryAccountLabel}: ${input.maskedBeneficiaryAccount}`,
          `${labels.verificationTitle}: ${verificationUrl}`,
        ]

  const plainText = [
    `[${bannerText}]`,
    `${labels.docTitle} — ${documentNumber} (v${quote.version})`,
    `${labels.currencyLabel}: ${quote.currency} | ${labels.incotermLabel}: ${incotermWithPlace} | ${labels.validUntilLabel}: ${quote.validUntilIso}`,
    '',
    `${labels.sellerSectionTitle}: ${input.sellerLegalName}`,
    `${input.sellerAddress}`,
    `${labels.buyerSectionTitle}: ${input.buyerCompanyName} (${labels.contactLabel}: ${input.buyerContactName})`,
    '',
    ...plainLines,
    '',
    `${labels.grandTotalLabel}: ${totalFormatted}`,
    `${labels.taxNoticeTitle} (${quote.incoterm}): ${taxHint}`,
    '',
    ...plainPaymentLines,
  ].join('\n')

  const contentSha256 = createHash('sha256').update(html, 'utf8').digest('hex')

  return {
    documentNumber,
    statusBanner,
    verificationUrl,
    html,
    plainText,
    contentSha256,
  }
}
