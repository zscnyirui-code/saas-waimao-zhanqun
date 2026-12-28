// 已存报价的 PDF（仓库没有 PDF 库）：A4、Helvetica 排西文与数字，中文用 PDF 阅读器内置的 STSong-Light（Adobe-GB1）。
// 只画库里已保存的内容；已发出的单据内容由数据库冻结。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { decryptPayoutDetails, fieldKey } from '@platform/db-repositories/payout-details'
import { formatMinorMoney } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { readMerchantQuoteDetail, SELLER_LEGAL_NAME_SQL } from '@/server/merchant-quotes-payments'
import { quoteShownStatusSql, trimQuantity } from '@/server/quote-editor-server'
import type { AdminSession } from '@/server/session'

export type QuotePdfKind = 'quote' | 'pi'

const LABELS = {
  en: {
    QUOTE: 'Quotation',
    PROFORMA: 'Proforma Invoice',
    SAMPLE: 'Sample Order',
    number: 'Document No.',
    draft: 'DRAFT - not issued, not valid for payment',
    expired: 'EXPIRED',
    revised: 'SUPERSEDED BY A NEWER VERSION',
    withdrawn: 'WITHDRAWN',
    dutiesSeller: 'Import duties and taxes: borne by the seller',
    dutiesBuyer: 'Import duties and taxes: borne by the buyer',
    version: 'Version',
    date: 'Date',
    validUntil: 'Valid until',
    seller: 'Seller',
    incoterm: 'Incoterm',
    description: 'Description',
    quantity: 'Qty',
    unitPrice: 'Unit price',
    amount: 'Amount',
    total: 'Total',
    tbc: 'to be confirmed',
    paymentTerms: 'Payment terms',
    leadTime: 'Lead time',
    notes: 'Notes',
    terms: 'Terms',
    payTo: 'Bank account for payment',
    holder: 'Account holder',
    bank: 'Bank',
    bankCountry: 'Bank country',
    bankAddress: 'Bank address',
    accountNumber: 'Account number',
    currency: 'Currency',
    noBank: 'Bank details are not shown on this document. Confirm the payment account with the seller before you pay.',
  },
  zh: {
    QUOTE: '报价单 Quotation',
    PROFORMA: '形式发票 Proforma Invoice',
    SAMPLE: '样品单 Sample Order',
    number: '单据编号',
    draft: '草稿：尚未签发，不可据此付款',
    expired: '已过期',
    revised: '已被新版本替代',
    withdrawn: '已撤回',
    dutiesSeller: '进口关税及税费：由卖方承担',
    dutiesBuyer: '进口关税及税费：由买方承担',
    version: '版本',
    date: '日期',
    validUntil: '有效期至',
    seller: '卖方',
    incoterm: '贸易术语',
    description: '品名与规格',
    quantity: '数量',
    unitPrice: '单价',
    amount: '金额',
    total: '总计',
    tbc: '待确认',
    paymentTerms: '付款条件',
    leadTime: '交货周期',
    notes: '备注',
    terms: '条款',
    payTo: '收款账户',
    holder: '户名',
    bank: '开户银行',
    bankCountry: '开户银行所在国家/地区',
    bankAddress: '银行地址',
    accountNumber: '账号',
    currency: '币种',
    noBank: '本单据未显示收款账户，付款前请与卖方确认收款账户。',
  },
} as const

// Helvetica 标准字宽（AFM，0x20–0x7E）
const HELVETICA = (
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 ' +
  '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 ' +
  '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'
)
  .split(' ')
  .map(Number)

const isLatin = (code: number) => (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)
const charWidth = (ch: string) => {
  const code = ch.codePointAt(0) ?? 0
  return isLatin(code) ? (HELVETICA[code - 0x20] ?? 556) : 1000
}
const textWidth = (text: string, size: number) => (Array.from(text).reduce((sum, ch) => sum + charWidth(ch), 0) * size) / 1000

function utf16Hex(text: string): string {
  let hex = ''
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0')
  return hex.toUpperCase()
}

/** 一段文字按字体分段画出 */
function drawText(x: number, y: number, size: number, text: string): string {
  const runs: { latin: boolean; text: string }[] = []
  for (const ch of text) {
    const latin = isLatin(ch.codePointAt(0) ?? 0)
    const last = runs.at(-1)
    if (last && last.latin === latin) last.text += ch
    else runs.push({ latin, text: ch })
  }
  const shows = runs.map((r) => (r.latin ? `/F1 ${size} Tf (${r.text.replace(/[\\()]/g, '\\$&')}) Tj` : `/F2 ${size} Tf <${utf16Hex(r.text)}> Tj`))
  return `BT ${x.toFixed(2)} ${y.toFixed(2)} Td ${shows.join(' ')} ET`
}

/** 按宽度折行：西文尽量在空格处断开，中文可在任意字后断开 */
function wrap(text: string, size: number, width: number): string[] {
  const out: string[] = []
  for (const paragraph of text.split(/\r?\n/)) {
    let line = ''
    for (const ch of paragraph.replace(/\t/g, ' ')) {
      if (textWidth(line + ch, size) <= width) {
        line += ch
        continue
      }
      const space = isLatin(ch.codePointAt(0) ?? 0) ? line.lastIndexOf(' ') : -1
      out.push(space > 0 ? line.slice(0, space) : line)
      line = (space > 0 ? line.slice(space + 1) : '') + ch
    }
    out.push(line)
  }
  return out
}

function buildPdf(pages: readonly string[]): Uint8Array {
  // 1 目录，2 页面树，3–6 字体，之后每页两个对象
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${7 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UTF16-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor 6 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
  ]
  pages.forEach((content, i) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${8 + i * 2} 0 R >>`)
    objects.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`)
  })
  let out = '%PDF-1.7\n'
  const offsets = objects.map((body, i) => {
    const offset = Buffer.byteLength(out, 'latin1')
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return offset
  })
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** One-column document for other stored records (refund confirmations). */
export function renderTextPdf(lines: readonly { readonly text: string; readonly size?: number }[]): Uint8Array {
  const pages: string[][] = [[]]
  let y = 790
  for (const { text, size = 10 } of lines) {
    for (const line of wrap(text, size, 495)) {
      if (y - size * 1.5 < 50) {
        pages.push([])
        y = 790
      }
      pages.at(-1)?.push(drawText(50, y, size, line))
      y -= size * 1.5
    }
  }
  return buildPdf(pages.map((commands) => commands.join('\n')))
}

/** The account frozen on the quote, or null (1348 decides); a number that cannot be read is left out, and not logged */
async function readDocumentBankAccount(tx: Tx, tenantId: string, quoteId: string) {
  const row = (
    await tx.query<{ holder_name: string; bank_name: string; bank_country: string; swift_bic: string | null; currency: string; details_enc: Uint8Array }>(
      `SELECT holder_name, bank_name, bank_country, swift_bic, currency, details_enc FROM public.e1_quote_document_bank_account($1::uuid)`,
      [quoteId],
    )
  ).rows[0]
  const key = fieldKey()
  if (!row || !key) return null
  try {
    return { ...row, ...decryptPayoutDetails(row.details_enc, key, tenantId) }
  } catch {
    return null
  }
}

export async function renderMerchantQuotePdf(
  db: Db,
  session: AdminSession,
  quoteId: string,
  kind: QuotePdfKind,
): Promise<{ readonly fileName: string; readonly bytes: Uint8Array }> {
  const detail = await readMerchantQuoteDetail(db, session, quoteId)
  const extra = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      locale: string
      revision: number
      notes: string | null
      terms: string | null
      issued_at: Date | null
      created_at: Date
      seller: string
      shown_status: string
    }>(
      `SELECT ${quoteShownStatusSql('q')} AS shown_status, q.locale, q.revision, q.notes, q.terms, q.sent_at AS issued_at, q.created_at,
              coalesce((SELECT v.document->>'sellerLegalName' FROM quote_version v WHERE v.tenant_id = q.tenant_id AND v.quote_id = q.id), ${SELLER_LEGAL_NAME_SQL}) AS seller
         FROM quote q
         JOIN tenant t ON t.id = q.tenant_id
        WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`,
      [quoteId],
    )
    const bank = kind === 'pi' ? await readDocumentBankAccount(tx, session.tenantId, quoteId) : null
    return res.rows[0] && { ...res.rows[0], bank }
  })
  if (!extra) throw new AppError('not_found', 'quote not found')

  const { quote, lines } = detail
  const t = LABELS[extra.locale.startsWith('zh') ? 'zh' : 'en']
  const money = (minor: string) => formatMinorMoney(BigInt(minor), quote.currency, 'en')
  const pages: string[][] = [[]]
  let y = 790
  const push = (command: string) => pages.at(-1)?.push(command)
  const space = (height: number) => {
    if (y - height < 50) {
      pages.push([])
      y = 790
    }
  }
  const text = (value: string, size = 10, x = 50, width = 495) => {
    for (const line of wrap(value, size, width)) {
      space(size * 1.5)
      push(drawText(x, y, size, line))
      y -= size * 1.5
    }
  }
  const right = (value: string, edge: number, size = 10) => push(drawText(edge - textWidth(value, size), y, size, value))
  const rule = () => {
    push(`0.5 w 50 ${(y + 9).toFixed(2)} m 545 ${(y + 9).toFixed(2)} l S`)
    y -= 8
  }

  text(kind === 'pi' ? t.PROFORMA : t[quote.kind as 'QUOTE' | 'PROFORMA' | 'SAMPLE'], 18)
  y -= 4
  if (quote.status === 'DRAFT') text(t.draft, 11)
  else if (extra.shown_status === 'WITHDRAWN') text(t.withdrawn, 11)
  else if (extra.shown_status === 'EXPIRED') text(t.expired, 11)
  else if (quote.status === 'REVISED') text(t.revised, 11)
  text(`${t.seller}: ${extra.seller}`)
  if (quote.number) text(`${t.number}: ${quote.number}    ${t.version}: ${extra.revision}`)
  text(`${t.date}: ${(extra.issued_at ?? extra.created_at).toISOString().slice(0, 10)}`)
  if (quote.validUntilIso) text(`${t.validUntil}: ${quote.validUntilIso.slice(0, 10)}`)
  if (quote.incoterm) text(`${t.incoterm}: ${[quote.incoterm, quote.incotermPlace].filter(Boolean).join(' ')}`)
  if (quote.incoterm) text(quote.incoterm === 'DDP' ? t.dutiesSeller : t.dutiesBuyer)
  y -= 8

  const header = () => {
    push(drawText(50, y, 10, t.description))
    right(t.quantity, 340)
    right(t.unitPrice, 445)
    right(t.amount, 545)
    y -= 16
    rule()
  }
  header()
  for (const line of lines) {
    const description = wrap(line.description, 10, 210)
    const before = pages.length
    space(description.length * 15 + 6)
    if (pages.length > before) header()
    right(`${trimQuantity(line.quantity)} ${line.unit ?? ''}`.trim(), 340)
    right(line.unitPriceMinor === null ? t.tbc : money(line.unitPriceMinor), 445)
    right(line.amountMinor === null ? t.tbc : money(line.amountMinor), 545)
    for (const part of description) {
      push(drawText(50, y, 10, part))
      y -= 15
    }
    y -= 3
  }
  space(30)
  rule()
  right(`${t.total}: ${money(quote.totalMinor)}`, 545, 13)
  y -= 30

  if (kind === 'pi' && quote.status !== 'DRAFT') {
    const { bank } = extra
    if (bank) {
      space(130) // heading and first lines stay together
      text(t.payTo, 11)
      for (const [label, value] of [
        [t.holder, bank.holder_name],
        [t.bank, bank.bank_name],
        [t.bankCountry, bank.bank_country.trim()],
        [t.bankAddress, bank.bankAddress],
        [t.accountNumber, bank.accountNumber],
        ['SWIFT/BIC', bank.swift_bic],
        [t.currency, bank.currency],
      ]) {
        if (value) text(`${label}: ${value}`)
      }
    } else text(t.noBank)
    y -= 6
  }

  for (const [label, value] of [
    [t.paymentTerms, quote.paymentTerms],
    [t.leadTime, quote.leadTime],
    [t.notes, extra.notes],
    [t.terms, extra.terms],
  ] as const) {
    if (!value) continue
    text(label, 11)
    text(value)
    y -= 6
  }

  const stem = quote.number ?? `draft-${quote.id.slice(0, 8)}`
  return {
    fileName: `${stem}-${kind === 'pi' ? 'proforma' : 'quotation'}.pdf`,
    bytes: buildPdf(pages.map((commands) => commands.join('\n'))),
  }
}
