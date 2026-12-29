// 已存报价的 PDF：A4、Helvetica 排西文与数字；中文等其他文字把用到的字形嵌进文件（见 pdf-fonts.ts）。
// 只画库里已保存的内容；已发出的单据内容由数据库冻结。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { formatMinorMoney } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { sellerNameInTx } from '@/server/buyer-seller-name'
import { readMerchantQuoteDetail } from '@/server/merchant-quotes-payments'
import { drawText, embeddedFontObjects, printable, textWidth, type UsedChars, usedChars } from '@/server/pdf-fonts'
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
  },
} as const

// More characters than any line of visible text holds: zero-width marks alone would never fill one.
const MAX_LINE_CHARS = 400

/** 按宽度折行：西文尽量在空格处断开，中文可在任意字后断开 */
function wrap(text: string, size: number, width: number): string[] {
  const out: string[] = []
  for (const paragraph of printable(text).split(/\r?\n/)) {
    let line = ''
    // the width so far in thousandths of the size, so each character is measured once
    let units = 0
    let chars = 0
    for (const ch of paragraph.replace(/\t/g, ' ')) {
      const own = textWidth(ch, 1000)
      if (((units + own) * size) / 1000 <= width && chars < MAX_LINE_CHARS) {
        line += ch
        units += own
        chars++
        continue
      }
      const space = /[\p{Script=Han}\u3000-\uffef]/u.test(ch) ? -1 : line.lastIndexOf(' ')
      out.push(space > 0 ? line.slice(0, space) : line)
      line = (space > 0 ? line.slice(space + 1) : '') + ch
      units = textWidth(line, 1000)
      chars = Array.from(line).length
    }
    out.push(line)
  }
  return out
}

function buildPdf(pages: readonly string[], used: UsedChars): Uint8Array {
  // 1 目录，2 页面树，3 Helvetica，之后是用到的嵌入字体（每个 6 个对象），再之后每页两个对象
  const fonts: string[] = []
  const names = ['/F1 3 0 R']
  for (const id of ['F2', 'F3'] as const) {
    if (used[id].size === 0) continue
    names.push(`/${id} ${4 + fonts.length} 0 R`)
    fonts.push(...embeddedFontObjects(id, used[id], 4 + fonts.length))
  }
  const firstPage = 4 + fonts.length
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...fonts,
  ]
  pages.forEach((content, i) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${names.join(' ')} >> >> /Contents ${firstPage + 1 + i * 2} 0 R >>`,
    )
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
  const used = usedChars()
  let y = 790
  for (const { text, size = 10 } of lines) {
    for (const line of wrap(text, size, 495)) {
      if (y - size * 1.5 < 50) {
        pages.push([])
        y = 790
      }
      pages.at(-1)?.push(drawText(used, 50, y, size, line))
      y -= size * 1.5
    }
  }
  return buildPdf(
    pages.map((commands) => commands.join('\n')),
    used,
  )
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
      seller: string | null
      shown_status: string
    }>(
      `SELECT ${quoteShownStatusSql('q')} AS shown_status, q.locale, q.revision, q.notes, q.terms, q.sent_at AS issued_at, q.created_at,
              (SELECT v.document->>'sellerLegalName' FROM quote_version v WHERE v.tenant_id = q.tenant_id AND v.quote_id = q.id) AS seller
         FROM quote q
        WHERE q.tenant_id = app_tenant_id() AND q.id = $1::uuid`,
      [quoteId],
    )
    const row = res.rows[0]
    return row && { ...row, seller: row.seller ?? (await sellerNameInTx(tx, row.locale)).documentName }
  })
  if (!extra) throw new AppError('not_found', 'quote not found')

  const { quote, lines } = detail
  const t = LABELS[extra.locale.startsWith('zh') ? 'zh' : 'en']
  const money = (minor: string) => formatMinorMoney(BigInt(minor), quote.currency, 'en')
  const pages: string[][] = [[]]
  const used = usedChars()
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
      push(drawText(used, x, y, size, line))
      y -= size * 1.5
    }
  }
  const right = (value: string, edge: number, size = 10) => push(drawText(used, edge - textWidth(value, size), y, size, value))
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
    push(drawText(used, 50, y, 10, t.description))
    right(t.quantity, 340)
    right(t.unitPrice, 445)
    right(t.amount, 545)
    y -= 16
    rule()
  }
  header()
  for (const line of lines) {
    const description = wrap(line.description, 10, 210)
    // the quantity column is 75 points wide: a long unit goes under the number
    const count = trimQuantity(line.quantity)
    const full = `${count} ${line.unit ?? ''}`.trim()
    const quantity = textWidth(full, 10) <= 75 ? [full] : [count, ...wrap(line.unit ?? '', 10, 75)]
    const rows = Math.max(description.length, quantity.length)
    // a row is kept together when a page can hold it under the header; a taller one runs on from page to page
    const fits = rows * 15 + 6 <= 716
    const before = pages.length
    if (fits) space(rows * 15 + 6)
    if (pages.length > before) header()
    for (let i = 0; i < rows; i++) {
      if (y - 15 < 50) {
        pages.push([])
        y = 790
        header()
      }
      if (quantity[i] !== undefined) right(quantity[i] ?? '', 340)
      if (i === 0) {
        right(line.unitPriceMinor === null ? t.tbc : money(line.unitPriceMinor), 445)
        right(line.amountMinor === null ? t.tbc : money(line.amountMinor), 545)
      }
      if (description[i] !== undefined) push(drawText(used, 50, y, 10, description[i] ?? ''))
      y -= 15
    }
    y -= 3
  }
  space(30)
  rule()
  right(`${t.total}: ${money(quote.totalMinor)}`, 545, 13)
  y -= 30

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
    bytes: buildPdf(
      pages.map((commands) => commands.join('\n')),
      used,
    ),
  }
}
