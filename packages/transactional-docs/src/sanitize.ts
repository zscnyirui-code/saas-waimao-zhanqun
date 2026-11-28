// 严格服务端 HTML 实体转义与金额/数字格式化工具（遵循 sanitize-untrusted-html 纵深防御）。

import { money, safeInt, toMajorString } from '@platform/core'

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '=': '&#61;',
}

/**
 * 将不可信用户输入转义为安全的 HTML 文本实体（同时编码 `=` 为 `&#61;` 彻底阻断属性事件注入模式）。
 */
export function escapeHtml(raw: string): string {
  return String(raw).replace(/[&<>"'=]/g, (ch) => HTML_ENTITY_MAP[ch] ?? ch)
}

/**
 * 清理邮件主题中的换行与控制字符，防止邮件头注入。
 */
export function sanitizeHeaderLine(raw: string): string {
  let out = ''
  for (const ch of String(raw)) {
    const code = ch.charCodeAt(0)
    if (code === 0x0a || code === 0x0d) {
      out += ' '
    } else if (code >= 0x20 && code !== 0x7f) {
      out += ch
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

/**
 * 为整数添加千分位分隔符（纯字符串运算，不经过浮点与 ICU 差异）。
 */
export function formatIntegerWithCommas(value: number | bigint): string {
  const str = typeof value === 'bigint' ? value.toString() : String(safeInt(value, 'integer'))
  const isNeg = str.startsWith('-')
  const digits = isNeg ? str.slice(1) : str
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return isNeg ? `-${grouped}` : grouped
}

/**
 * 按 ISO 4217 小数位将最小货币单位格式化为带千分位的主单位数字字符串（如 USD 125000 -> "1,250.00"，JPY 125000 -> "125,000"）。
 */
export function formatMinorUnitsMajor(minorAmount: number, currency: string): string {
  const majorStr = toMajorString(money(minorAmount, currency))
  const parts = majorStr.split('.')
  const intRaw = parts[0] ?? '0'
  const fracPart = parts[1]
  const isNeg = intRaw.startsWith('-')
  const digits = isNeg ? intRaw.slice(1) : intRaw
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const signedHead = isNeg ? `-${grouped}` : grouped
  return fracPart !== undefined ? `${signedHead}.${fracPart}` : signedHead
}

/**
 * 计算行项目小计（最小货币单位，安全整数校验）。
 */
export function computeLineSubtotalMinor(quantity: number, unitPriceMinor: number): number {
  const qty = BigInt(safeInt(quantity, 'quantity'))
  const unit = BigInt(safeInt(unitPriceMinor, 'unitPriceMinor'))
  return safeInt(qty * unit, 'lineSubtotalMinor')
}

/**
 * 拼接防篡改发票核验链接 `/_api/invoice-verify/<token>`。
 */
export function buildInvoiceVerificationUrl(baseUrl: string, verificationQrToken: string): string {
  const trimmedBase = baseUrl.trim().replace(/\/+$/, '')
  return `${trimmedBase}/_api/invoice-verify/${encodeURIComponent(verificationQrToken)}`
}
