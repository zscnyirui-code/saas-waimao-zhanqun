// 商户导入的联系人名单：每行 邮箱、姓名、公司、国家（两位代码）
const SIMPLE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export interface DeclaredContactRowInput {
  readonly email: string
  readonly name: string
  readonly company: string | null
  readonly country: string
}

export function parseDeclaredContactLines(rawText: string): {
  readonly valid: readonly DeclaredContactRowInput[]
  readonly invalidLines: number
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const valid: DeclaredContactRowInput[] = []
  let invalidLines = 0
  let headerCountryIdx = -1

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? ''
    const parts = line.split(',').map((p) => p.trim())
    if (idx === 0 && !parts.some((p) => SIMPLE_EMAIL_RE.test(p)) && /email|country|name/i.test(line)) {
      headerCountryIdx = parts.findIndex((p) => /country/i.test(p))
      continue
    }
    const emailIdx = parts.findIndex((p) => SIMPLE_EMAIL_RE.test(p.toLowerCase()))
    // 姓名、公司也可能只有两个字母（Li、Jo、Al），不能认成国家：先按表头的列，没有表头取最后一个两字母列
    const isCountry = (p: string, i: number) => i !== emailIdx && /^[A-Za-z]{2}$/.test(p)
    const countryIdx = isCountry(parts[headerCountryIdx] ?? '', headerCountryIdx) ? headerCountryIdx : parts.findLastIndex(isCountry)
    if (emailIdx < 0 || countryIdx < 0) {
      invalidLines++
      continue
    }
    const email = (parts[emailIdx] ?? '').toLowerCase()
    const country = (parts[countryIdx] ?? '').toUpperCase()
    if (email.length > 320) {
      invalidLines++
      continue
    }
    const remaining = parts.filter((_, i) => i !== emailIdx && i !== countryIdx && Boolean(parts[i]))
    const name = (remaining[0] || email.split('@')[0] || 'Contact').slice(0, 200)
    const company = remaining[1] ? remaining[1].slice(0, 300) : null
    valid.push({ email, name, company, country })
  }

  return { valid, invalidLines }
}
