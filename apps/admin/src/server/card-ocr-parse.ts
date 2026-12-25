// D4-07：把 OCR 读出的行归到字段里。全是确定性规则；认不准的留空，让商户自己填。
import { extractEmailDomain, inferCompanyDomain } from '@platform/crm-inquiries/spam-and-intake'

export interface CardFields {
  name: string
  company: string
  jobTitle: string
  email: string
  phone: string
  website: string
  country: string
}

export const EMPTY_CARD: CardFields = { name: '', company: '', jobTitle: '', email: '', phone: '', website: '', country: '' }

const EMAIL_RE = /[A-Za-z0-9._%+-]+ ?@ ?[A-Za-z0-9-]+(?: ?\. ?[A-Za-z0-9-]+)+/
const WEB_RE =
  /(?:https?:\/\/|www\.)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+[^\s,;|]*|\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|net|org|io|co|de|cn|uk|fr|it|es|nl|au|in|my|sg|ae|br|jp|kr|pl|tr|ru|vn|th|id)\b(?:\.[a-z]{2})?/i
const TITLE_RE =
  /\b(manager|director|ceo|cto|coo|cfo|founder|owner|president|officer|engineer|buyer|purchas(?:ing|er)|procurement|sourcing|sales|marketing|consultant|representative|executive|supervisor|specialist|coordinator|head of|partner|assistant|analyst|designer|architect|merchandiser)\b/i
const COMPANY_RE =
  /(?:\b(?:ltd|limited|llc|inc|incorporated|corp|corporation|gmbh|s\.?a\.?r\.?l|s\.?r\.?l|s\.p\.a|b\.v|n\.v|pty|sdn\.? ?bhd|pvt|plc|fze|fzc|co\.|company|group|trading|industries|imports?|exports?|enterprises?|holdings?)(?![A-Za-z])|\b(?:AG|AB|AS|Oy|KG|SA)\b\.?$)/i
const ADDRESS_RE = /\b(street|st\.|road|rd\.|avenue|ave|floor|suite|building|block|district|strasse|straße|p\.?o\.? box|city|zip)\b/i

const COUNTRIES: ReadonlyArray<readonly [string, RegExp]> = [
  ['US', /\b(U\.?S\.?A\.?|United States)(?![A-Za-z])/],
  ['GB', /\b(United Kingdom|U\.K\.|England|Scotland)(?![A-Za-z])/i],
  ['DE', /\b(Germany|Deutschland)\b/i],
  ['FR', /\bFrance\b/i],
  ['IT', /\b(Italy|Italia)\b/i],
  ['ES', /\b(Spain|España)(?![A-Za-z])/i],
  ['NL', /\b(Netherlands|Holland)\b/i],
  ['PL', /\bPoland\b/i],
  ['SE', /\bSweden\b/i],
  ['NO', /\bNorway\b/i],
  ['AU', /\bAustralia\b/i],
  ['NZ', /\bNew Zealand\b/i],
  ['CA', /\bCanada\b/i],
  ['BR', /\b(Brazil|Brasil)\b/i],
  ['MX', /\b(Mexico|México)(?![A-Za-z])/i],
  ['IN', /\bIndia\b/i],
  ['CN', /\bChina\b/i],
  ['JP', /\bJapan\b/i],
  ['KR', /\bKorea\b/i],
  ['VN', /\b(Vietnam|Viet Nam)\b/i],
  ['TH', /\bThailand\b/i],
  ['MY', /\bMalaysia\b/i],
  ['SG', /\bSingapore\b/i],
  ['ID', /\bIndonesia\b/i],
  ['AE', /\b(United Arab Emirates|U\.A\.E\.?|UAE|Dubai)(?![A-Za-z])/i],
  ['SA', /\bSaudi Arabia\b/i],
  ['TR', /\b(Turkey|Türkiye)(?![A-Za-z])/i],
  ['ZA', /\bSouth Africa\b/i],
  ['RU', /\bRussia\b/i],
]

/** 只收一国独用的区号；+1、+7 多国共用，不猜 */
const DIAL: Record<string, string> = {
  '27': 'ZA',
  '31': 'NL',
  '33': 'FR',
  '34': 'ES',
  '39': 'IT',
  '44': 'GB',
  '46': 'SE',
  '47': 'NO',
  '48': 'PL',
  '49': 'DE',
  '52': 'MX',
  '55': 'BR',
  '60': 'MY',
  '61': 'AU',
  '62': 'ID',
  '64': 'NZ',
  '65': 'SG',
  '66': 'TH',
  '81': 'JP',
  '82': 'KR',
  '84': 'VN',
  '86': 'CN',
  '90': 'TR',
  '91': 'IN',
  '966': 'SA',
  '971': 'AE',
}

/** 带国际区号（+ 或 00）才能规整成 E.164；没有区号的原样返回，保存时由商户补 */
export function toE164(raw: string): string | null {
  const text = raw.replace(/\(\s*0\s*\)/g, '').trim()
  if (!/^(\+|00)/.test(text)) return null
  const digits = text.replace(/^00/, '').replace(/\D/g, '')
  return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

export function parseCard(lines: readonly string[]): CardFields {
  const out: CardFields = { ...EMPTY_CARD }
  const rest: string[] = []
  const phones: { value: string; rank: number }[] = []

  for (const line of lines) {
    let text = line.replace(/\s+/g, ' ').trim()
    const email = EMAIL_RE.exec(text)?.[0]
    if (email) {
      out.email ||= email.replace(/ /g, '').toLowerCase()
      text = text.replace(email, ' ')
    }
    const web = WEB_RE.exec(text)?.[0]
    if (web) {
      out.website ||= web.replace(/[.]+$/, '').toLowerCase()
      text = text.replace(web, ' ')
    }
    let hasPhone = false
    // 一行里可能并排写着电话和传真：按号码前面的标签分开看
    for (const m of text.matchAll(/(\+|00)?[\d][\d ().-]{5,}\d/g)) {
      if (m[0].replace(/\D/g, '').length < 7) continue
      hasPhone = true
      const label =
        text
          .slice(0, m.index)
          .split(/[\d|,;]/)
          .pop() ?? ''
      if (/fax|\bf\b[.:]?/i.test(label)) continue
      phones.push({ value: m[0].trim(), rank: (toE164(m[0]) ? 2 : 0) + (/mob|cell|whats|\bm\b/i.test(label) ? 1 : 0) })
    }
    if (hasPhone || email || web) continue
    text = text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.)]+$/gu, '')
    if (text.length > 1) rest.push(text)
  }

  const best = phones.sort((a, b) => b.rank - a.rank)[0]?.value
  if (best) out.phone = toE164(best) ?? best

  const country = COUNTRIES.find(([, re]) => lines.some((l) => re.test(l)))?.[0]
  const dialled = out.phone.startsWith('+') ? (DIAL[out.phone.slice(1, 4)] ?? DIAL[out.phone.slice(1, 3)]) : undefined
  out.country = country ?? dialled ?? ''

  // 同一行写“姓名, 职位”时拆开
  const parts = rest.flatMap((l) => (TITLE_RE.test(l) && !COMPANY_RE.test(l) ? l.split(/\s*(?:,|\||\s[-–—]\s)\s*/) : [l]))
  const emailDomain = inferCompanyDomain(extractEmailDomain(out.email), undefined)
  const domainLabel = squash((emailDomain ?? out.website.replace(/^https?:\/\/|^www\./g, '')).split('.')[0] ?? '')
  const matchesDomain = (l: string) => domainLabel.length > 2 && (squash(l).includes(domainLabel) || (squash(l).length > 3 && domainLabel.includes(squash(l))))

  out.company = parts.find((l) => COMPANY_RE.test(l)) ?? ''
  const isName = (l: string) =>
    l !== out.company && !TITLE_RE.test(l) && !ADDRESS_RE.test(l) && /^(?:\p{Lu}[\p{L}'.-]*)(?: (?:\p{Lu}[\p{L}'.-]*|de|van|von|da|bin|al)){1,3}$/u.test(l)
  const local = squash(out.email.split('@')[0] ?? '')
  const inEmail = (l: string) => l.split(' ').some((w) => squash(w).length > 2 && local.includes(squash(w)))
  const candidates = parts.filter((l) => isName(l) && !COUNTRIES.some(([, re]) => re.test(l)))
  const titleAt = parts.findIndex((l) => TITLE_RE.test(l) && !COMPANY_RE.test(l))
  out.name =
    candidates.find(inEmail) ??
    candidates.find((l) => titleAt >= 0 && Math.abs(parts.indexOf(l) - titleAt) === 1 && !matchesDomain(l)) ??
    candidates.find((l) => !matchesDomain(l)) ??
    ''
  out.company ||= parts.find((l) => l !== out.name && !TITLE_RE.test(l) && matchesDomain(l)) ?? ''
  out.jobTitle = titleAt >= 0 ? (parts[titleAt] ?? '') : ''
  return out
}

/** 没读出任何能认人或认公司的内容，就当作没读出来 */
export function cardWasRead(f: CardFields): boolean {
  return Boolean(f.email || f.phone || (f.name && f.company))
}
