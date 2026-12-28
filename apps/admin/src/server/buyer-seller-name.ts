// The one rule for the company name in documents and mails to a buyer: a saved name in the buyer's language, never a
// translation. A quote in another language than Chinese also keeps the Chinese legal name, which is what binds.
import type { Tx } from '@platform/db'

type Names = Readonly<Record<string, string | undefined>>

export interface SellerNames {
  readonly legal_name: string
  readonly display_name_zh: string | null
  readonly legal_names: Names | null
  readonly short_names: Names | null
}

const HAN = /\p{Script=Han}/u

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

export function buyerSellerName(source: SellerNames, locale: string): { readonly name: string; readonly documentName: string } {
  const legal = clean([...ordered(source.legal_names), source.legal_name])
  const display = clean([...ordered(source.short_names), source.display_name_zh])
  const registered = legal.find((n) => HAN.test(n))
  if (locale.startsWith('zh')) {
    const name = registered ?? display.find((n) => HAN.test(n)) ?? legal[0] ?? ''
    return { name, documentName: name }
  }
  const latin = [...legal, ...display].find((n) => !HAN.test(n))
  const name = latin ?? registered ?? ''
  return { name, documentName: latin && registered ? `${latin} (${registered})` : name }
}

/** For a query that joins tenant `t` with its company_profile `p` */
export const SELLER_NAME_COLUMNS = 't.legal_name, t.display_name_zh, p.legal_names, p.short_names'

export async function sellerNameInTx(tx: Tx, locale: string) {
  const res = await tx.query<SellerNames>(
    `SELECT ${SELLER_NAME_COLUMNS} FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id WHERE t.id = app_tenant_id()`,
  )
  const row = res.rows[0]
  return row ? buyerSellerName(row, locale) : { name: '', documentName: '' }
}

/** SQL for a quote `q`: a draft in another language than Chinese whose seller has no saved name without Chinese characters */
export const SELLER_NAME_MISSING_SQL = `(q.status = 'DRAFT' AND q.locale !~ '^zh' AND NOT EXISTS (
  SELECT 1 FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id
   CROSS JOIN LATERAL (VALUES (t.legal_name), (t.display_name_zh)
                        UNION ALL SELECT value FROM jsonb_each_text(coalesce(p.legal_names, '{}'))
                        UNION ALL SELECT value FROM jsonb_each_text(coalesce(p.short_names, '{}'))) n(name)
   WHERE t.id = q.tenant_id AND btrim(n.name) <> '' AND n.name !~ '[㐀-鿿]'))`
