import type { FactRecord } from '@platform/core'

// 只看本次已核验的引用。模板没有逐项 SKU 绑定，多产品询盘不能拼接各自的价格、交期和证书。
function productTerms(productIds: readonly string[], facts: readonly FactRecord[]) {
  const prices = new Set<string>()
  const leadTimes = new Set<string>()
  const certifications = new Set<string>()
  const product = productIds.length === 1 ? productIds[0] : null
  for (const { subjectType, subjectId, attributeKey, value } of facts) {
    if (!product || subjectType !== 'PRODUCT' || subjectId !== product) continue
    if (attributeKey === 'unit_price' && value.t === 'number' && value.unit) prices.add(value.unit + ' ' + value.n)
    if (attributeKey === 'lead_time_days' && value.t === 'number' && value.unit) leadTimes.add(value.n + ' ' + value.unit)
    if (attributeKey === 'certifications' && value.t === 'list') {
      for (const item of value.items) if (typeof item === 'string') certifications.add(item)
    }
  }
  return { prices, leadTimes, certifications }
}

// 只接受完整的十进制金额（可有三位分组）。后缀不能把一段无效金额拆成一个较小的合法金额。
const PRICE = /^(\s*)([A-Z]{3})\s+((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?=$|\s|[.!;]$)/
const LEAD = /^(\d+)\s+(days?)(?=$|\s|[.!;]$)/i
const COMPARISON = /^(?:\s+per\s+unit)?\s+(?:lower|higher|shorter|longer|less|more|earlier|later|cheaper|faster|slower)\b/i
const CERT = /^(\s*)(CE|UKCA|ISO\s+\d{4,5}(?::\d{4})?)(\s+certifications?)?(\s*[.!;]?)$/i
const NON_ASSERTION = /^\s*(?:please\s+confirm\s+(?:whether|if|that)|we\s+(?:cannot|can't|can’t|do\s+not|don't|don’t)\s+(?:guarantee|promise))\b/i
const PROMISE = /^\s*we\s+(?:can\s+)?(?:guarantee|promise)\s+/i

// 从末尾的 certification(s) 反向标出可共用该名词的位置。仅跨过逗号、and 和裸认证名；
// 遇到转折或另一谓词立即断开。正向仍须匹配肯定陈述及对应产品，不单靠这张表替换正文。
function sharedCertificateNouns(parts: readonly string[]): Set<number> {
  const shared = new Set<number>()
  let endsInNoun = false
  for (let i = parts.length - 1; i >= 0; i--) {
    const token = parts[i]?.trim()
    if (!token || token === ',' || /^and$/i.test(token)) continue
    if (endsInNoun) shared.add(i)
    const cert = CERT.exec(token)
    endsInNoun = Boolean(cert && (cert[3] || endsInNoun))
  }
  return shared
}

// D3-02：限于英文模板的明确陈述和 “We guarantee/promise …” 并列项；不在任意正文中搜索数字。
export function markPendingTerms(template: string, productIds: readonly string[], facts: readonly FactRecord[]): string {
  const { prices, leadTimes, certifications } = productTerms(productIds, facts)

  function renderTerms(term: string, promised: boolean): string {
    const price = /^\s*(?:(?:the|our)\s+)?unit\s+price\s+is\s+/i.exec(term)?.[0] ?? ''
    if (price || promised) {
      const value = term.slice(price.length)
      const match = PRICE.exec(value)
      if (match) {
        const [raw, space = '', currency = '', amount = ''] = match
        const tail = value.slice(raw.length)
        if ((!price && !/^\s+per\s+unit\b/i.test(tail)) || COMPARISON.test(tail)) return term
        // 只规范分组和小数尾零，不能把更多小数位舍入成已核实的价格。
        const decimal = amount.replaceAll(',', '')
        const exact = decimal.includes('.') ? decimal.replace(/0+$/, '').replace(/\.$/, '') : decimal
        return prices.has(currency + ' ' + exact) ? term : price + space + '[PRICE]' + tail
      }
    }

    const lead = /^\s*(?:(?:the|our)\s+)?lead[ -]time\s+is\s+/i.exec(term)?.[0] ?? (promised && /^\s*delivery\s+(?:in|within)\s+/i.exec(term)?.[0])
    if (!lead) return term
    const days = LEAD.exec(term.slice(lead.length))
    if (!days) return term
    const [raw, n = '', unit = ''] = days
    const tail = term.slice(lead.length + raw.length)
    return COMPARISON.test(tail) || leadTimes.has(n + ' ' + unit.toLowerCase()) ? term : lead + '[LEAD_TIME]' + tail
  }

  function renderSentence(sentence: string): string {
    if (sentence.endsWith('?')) return sentence
    let mode: 'statement' | 'promise' | 'nonAssertion' = 'statement'
    let certificateList = false
    const parts = sentence.split(/(,(?![\d,.])|\b(?:and|but|however|yet)\b)/i)
    const shared = sharedCertificateNouns(parts)

    function renderPart(part: string, index: number): string {
      // 逗号和 and 延续整组询问/否定；明确的转折或新的承诺才另起作用域。
      if (index % 2 === 1) {
        if (/^(?:but|however|yet)$/i.test(part)) {
          mode = 'statement'
          certificateList = false
        }
        return part
      }
      if (!part.trim()) return part
      const continuing = certificateList
      certificateList = false
      const promise = PROMISE.exec(part)?.[0] ?? ''
      if (NON_ASSERTION.test(part)) mode = 'nonAssertion'
      if (promise) mode = 'promise'
      else if (mode === 'promise' && /^\s*we\b/i.test(part)) mode = 'statement'
      if (mode === 'nonAssertion') return part

      const term = part.slice(promise.length)
      const product = /^\s*(?:(?:the|our)\s+)?product\s+has\s+/i.exec(term)?.[0] ?? ''
      if (product || mode === 'promise' || continuing) {
        const cert = CERT.exec(term.slice(product.length))
        if (cert && (cert[3] || shared.has(index))) {
          certificateList = true
          const [, space = '', name = '', noun = '', tail = ''] = cert
          return certifications.has(name.toUpperCase()) ? part : promise + product + space + '[CERTIFICATION]' + noun + tail
        }
      }
      return promise + renderTerms(term, mode === 'promise')
    }

    return parts.map(renderPart).join('')
  }

  // 问号仅作用于本句；小数点不是句号。保留原有标点、空白和换行。
  return template
    .split(/(?<=[?!;\n])|(?<=\.)(?!\d)/)
    .map(renderSentence)
    .join('')
}
