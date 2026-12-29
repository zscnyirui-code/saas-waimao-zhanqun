// The one rule for the company name in documents and mails to a buyer: a saved name in the buyer's language, never a
// translation. A quote in another language than Chinese also keeps the Chinese legal name, which is what binds.
import type { Tx } from '@platform/db'

type Names = Readonly<Record<string, string | undefined>>

export interface SellerNames {
  readonly legal_name: string
  readonly display_name_zh: string | null
  readonly legal_names: Names | null
  readonly short_names: Names | null
  /** /content/brand: a private company name keeps the saved names out of what buyers read, except a quote */
  readonly field_visibility?: Readonly<Record<string, string>> | null
}

const HAN = /\p{Script=Han}/u
/** "永鑫照明 Yongxin Lighting" has an English name; only Chinese characters without any Latin letter do not */
export const chineseOnly = (name: string) => HAN.test(name) && !/[A-Za-z]/.test(name)

/** In a fixed order: en, zh-CN, vi, then any */
const ordered = (names: Names | null) => [
  names?.en,
  names?.['zh-CN'],
  names?.vi,
  ...Object.keys(names ?? {})
    .sort()
    .map((k) => names?.[k]),
]

const clean = (names: readonly (string | null | undefined)[]) => names.map((n) => (n ?? '').replace(/[<>\r\n\t]/g, ' ').trim()).filter(Boolean)

/**
 * `name` signs the mails; the database gives the inquiry receipt the same one (migration 1439, keep them in step).
 * `documentName` is the seller on a quote, where the legal name counts.
 */
export function buyerSellerName(source: SellerNames, locale: string): { readonly name: string; readonly documentName: string } {
  const shown = source.field_visibility?.companyName !== 'private'
  const legal = clean([...ordered(shown ? source.legal_names : null), source.legal_name])
  const display = clean([...ordered(shown ? source.short_names : null), source.display_name_zh])
  const registered = clean([...ordered(source.legal_names), source.legal_name]).find((n) => HAN.test(n))
  if (locale.startsWith('zh')) {
    const brand = clean([shown ? source.short_names?.['zh-CN'] : null]).find((n) => HAN.test(n))
    const name = brand ?? legal.find((n) => HAN.test(n)) ?? display.find((n) => HAN.test(n)) ?? legal[0] ?? ''
    return { name: name.slice(0, 200), documentName: registered ?? name }
  }
  const latin = [...legal, ...display].find((n) => !HAN.test(n))
  const name = latin ?? legal.find((n) => HAN.test(n)) ?? display[0] ?? ''
  const written =
    latin ?? clean([...ordered(source.legal_names), source.legal_name, ...ordered(source.short_names), source.display_name_zh]).find((n) => !HAN.test(n))
  return { name: name.slice(0, 200), documentName: written && registered ? `${written} (${registered})` : (written ?? registered ?? '') }
}

/** For a query that joins tenant `t` with its company_profile `p` */
export const SELLER_NAME_COLUMNS = 't.legal_name, t.display_name_zh, p.legal_names, p.short_names, p.field_visibility'

export async function sellerNameInTx(tx: Tx, locale: string) {
  const res = await tx.query<SellerNames>(
    `SELECT ${SELLER_NAME_COLUMNS} FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id WHERE t.id = app_tenant_id()`,
  )
  const row = res.rows[0]
  return row ? buyerSellerName(row, locale) : { name: '', documentName: '' }
}

/** SQL for a quote `q`: a draft in another language than Chinese whose seller has no saved name with an English part */
export const SELLER_NAME_MISSING_SQL = `(q.status = 'DRAFT' AND q.locale !~ '^zh' AND NOT EXISTS (
  SELECT 1 FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id
   CROSS JOIN LATERAL (VALUES (t.legal_name, true), (t.display_name_zh, false)
                        UNION ALL SELECT value, true FROM jsonb_each_text(coalesce(p.legal_names, '{}'))
                        UNION ALL SELECT value, false FROM jsonb_each_text(coalesce(p.short_names, '{}'))) n(name, legal)
   -- as buyerSellerName: a name without Chinese characters, or else a legal name with English words beside them
   WHERE t.id = q.tenant_id AND btrim(n.name) <> '' AND (n.name !~ '[㐀-鿿]' OR (n.legal AND n.name ~ '[A-Za-z]'))))`
