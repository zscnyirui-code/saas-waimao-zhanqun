// G4-03: 经营周报的建议。只用本工作区已落库的记录按固定规则现算，不调模型。
// 每条带依据（value / total）；样本不够或没有达到阈值的规则不出建议，不凑数。后台页面和周一邮件共用。
// 定时器用纯 node 加载本文件：不能用 '@/' 别名。
import type { Tx } from '@platform/db'
import { visibleInquirySql } from './own-inquiry-sql.ts'

export const SUGGESTION_KEYS = ['slowReplies', 'visitsNoInquiry', 'quotesWaiting', 'productsNoImage', 'productsNoPrice'] as const
export type SuggestionKey = (typeof SUGGESTION_KEYS)[number]
export type WeeklySuggestion = { readonly key: SuggestionKey; readonly value: number; readonly total: number }
export const MAX_SUGGESTIONS = 3

type Rule = {
  readonly permissions: readonly string[]
  readonly sql: string
  readonly holds: (value: number, total: number) => boolean
}

const RULES: Record<SuggestionKey, Rule> = {
  // 近 30 天收到、已满 24 小时的询盘里，超过 24 小时才回复或仍未回复的。至少 3 条样本且占到三分之一。
  slowReplies: {
    permissions: ['inquiry.view'],
    sql: `SELECT count(*) FILTER (WHERE first_replied_at IS NULL OR first_replied_at - received_at > interval '24 hours')::int AS value,
                 count(*)::int AS total
            FROM inquiry i
           WHERE tenant_id = $1::uuid AND NOT is_test AND status <> 'SPAM' AND ${visibleInquirySql('i')}
             AND received_at >= $2::timestamptz - interval '30 days' AND received_at <= $2::timestamptz - interval '24 hours'`,
    holds: (value, total) => total >= 3 && value * 3 >= total,
  },
  // 近 30 天至少 100 次浏览而一条询盘都没有。
  visitsNoInquiry: {
    permissions: ['page.edit', 'inquiry.view'],
    sql: `SELECT (SELECT count(*)::int FROM inquiry i WHERE tenant_id = $1::uuid AND NOT is_test AND status <> 'SPAM' AND ${visibleInquirySql('i')}
                     AND received_at >= $2::timestamptz - interval '30 days') AS value,
                 (SELECT count(*)::int FROM analytics_event WHERE tenant_id = $1::uuid AND event_type = 'PAGE_VIEW'
                     AND occurred_at >= $2::timestamptz - interval '30 days') AS total`,
    holds: (value, total) => total >= 100 && value === 0,
  },
  // 发出超过 7 天、仍在有效期内、买家还没接受的报价。
  quotesWaiting: {
    permissions: ['quote.create'],
    sql: `SELECT count(*) FILTER (WHERE sent_at <= $2::timestamptz - interval '7 days')::int AS value, count(*)::int AS total
            FROM quote
           WHERE tenant_id = $1::uuid AND status IN ('SENT', 'VIEWED') AND (valid_until IS NULL OR valid_until > $2::timestamptz)`,
    holds: (value) => value > 0,
  },
  // 在架产品里没有已确认主图的。
  productsNoImage: {
    permissions: ['product.manage'],
    sql: `SELECT count(*) FILTER (WHERE NOT EXISTS (
                   SELECT 1 FROM product_asset pa JOIN asset a ON a.tenant_id = pa.tenant_id AND a.id = pa.asset_id
                    WHERE pa.tenant_id = p.tenant_id AND pa.product_id = p.id AND pa.role = 'MAIN'
                      AND pa.confirmed_at IS NOT NULL AND a.kind = 'IMAGE'))::int AS value,
                 count(*)::int AS total
            FROM product p
           WHERE p.tenant_id = $1::uuid AND p.status = 'ACTIVE'`,
    holds: (value) => value > 0,
  },
  // 允许显示价格（没有设成“询价”）但没有未过期公开价的在架产品。
  productsNoPrice: {
    permissions: ['product.manage'],
    sql: `SELECT count(*) FILTER (WHERE NOT EXISTS (
                   SELECT 1 FROM price_tier pt JOIN fact f ON f.tenant_id = pt.tenant_id AND f.id = pt.fact_id
                    WHERE pt.tenant_id = p.tenant_id AND pt.product_id = p.id AND f.status = 'CONFIRMED'
                      AND (f.valid_until IS NULL OR f.valid_until > ($2::timestamptz AT TIME ZONE 'UTC')::date)))::int AS value,
                 count(*)::int AS total
            FROM product p
           WHERE p.tenant_id = $1::uuid AND p.status = 'ACTIVE' AND p.price_display = 'AUTO'
             AND NOT EXISTS (SELECT 1 FROM product_setting s WHERE s.tenant_id = p.tenant_id AND s.price_display = 'INQUIRY')`,
    holds: (value) => value > 0,
  },
}

/** 在收件人 / 查看人自己的成员事务里现算；at 是算到哪个时刻为止。 */
export async function weeklySuggestionsIn(tx: Tx, tenantId: string, at: Date): Promise<WeeklySuggestion[]> {
  const found: WeeklySuggestion[] = []
  for (const key of SUGGESTION_KEYS) {
    if (found.length === MAX_SUGGESTIONS) break
    const { permissions, sql, holds } = RULES[key]
    const can = await tx.query<{ ok: boolean }>(`SELECT bool_and(app_member_can($1::uuid, p, 'read')) AS ok FROM unnest($2::text[]) AS p`, [
      tenantId,
      permissions,
    ])
    if (can.rows[0]?.ok !== true) continue
    const params = sql.includes('$2') ? [tenantId, at.toISOString()] : [tenantId]
    const row = (await tx.query<{ value: number; total: number }>(sql, params)).rows[0]
    if (row && holds(row.value, row.total)) found.push({ key, value: row.value, total: row.total })
  }
  return found
}
