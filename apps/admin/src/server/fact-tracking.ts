// B2-10 到期提醒与 B2-11 使用追踪：一律在读取时按库里的日期和引用现算，不依赖后台任务。

import { AppError, scanFactRefs } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { classifyHighRiskCategory } from '../lib/fact-evidence-rule'
import { OWN_CLAIM_SHOWN_SQL } from './own-claim'
import { displayFactValue, insertVersion } from './pages'
import type { AdminSession } from './session'

export interface FactUse {
  readonly kind: 'live' | 'page' | 'product' | 'price' | 'article' | 'quote' | 'post' | 'reply'
  readonly id: string
  readonly label: string
}

export interface TrackedFact {
  readonly factId: string
  readonly attributeKey: string
  readonly subject: string | null
  readonly value: string
  readonly validUntil: string | null
}

export interface FactTracking {
  /** 30 天内到期与已到期的事实；daysLeft ≤ 0 即已过期。liveRoutes：线上版本里还带着它的页面 */
  readonly expiring: readonly (TrackedFact & { readonly daysLeft: number; readonly useCount: number; readonly liveRoutes: readonly string[] })[]
  readonly used: readonly (TrackedFact & {
    readonly state: 'current' | 'expired' | 'replaced' | 'unusable'
    readonly replacement: { readonly factId: string; readonly value: string } | null
    readonly uses: readonly FactUse[]
    /** a certification with no checked certificate: the next publish does not show it */
    readonly notShown?: boolean
  })[]
  readonly canSync: boolean
}

// 与 pages.ts 的 usableFact 一致：到期日当天起不可用（UTC）。
const usable = (f: string) => `${f}.status = 'CONFIRMED' AND (${f}.valid_until IS NULL OR ${f}.valid_until > (now() AT TIME ZONE 'UTC')::date)`

async function can(tx: Tx, resource: string, level: 'read' | 'write'): Promise<boolean> {
  const r = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), $1, $2) AS ok`, [resource, level])
  return r.rows[0]?.ok === true
}

/** 现用事实：沿 supersedes_id 往后找到仍可用的那一条 */
async function replacements(tx: Tx, ids: readonly string[], locale: string) {
  const r = await tx.query<{ root: string; id: string; value: unknown }>(
    `WITH RECURSIVE chain(root, id) AS (
       SELECT id, id FROM fact WHERE tenant_id = app_tenant_id() AND id = ANY($1::uuid[])
       UNION SELECT c.root, f.id FROM chain c JOIN fact f ON f.tenant_id = app_tenant_id() AND f.supersedes_id = c.id)
     SELECT c.root, f.id, f.value FROM chain c JOIN fact f ON f.tenant_id = app_tenant_id() AND f.id = c.id
      WHERE c.id <> c.root AND ${usable('f')}`,
    [ids],
  )
  return new Map(r.rows.map((x) => [x.root, { factId: x.id, value: displayFactValue(x.value, locale) }]))
}

type PageRow = { id: string; route: string; draft_version: number; draft_data: { schemaVersion: number; locales: Record<string, never> } }

const pagesWithRefs = async (tx: Tx, lock = false) =>
  (
    await tx.query<PageRow>(
      `SELECT id, route, draft_version, draft_data FROM page
        WHERE tenant_id = app_tenant_id() AND draft_data @? 'lax $.**."$fact"' ORDER BY route ${lock ? 'FOR UPDATE' : ''}`,
    )
  ).rows

type Spec = Partial<Record<'pages' | 'catalogPages', { route?: string; document?: unknown }[]>>

/** 线上版本存下来的页面（含编译器自动排进产品页的事实） */
async function publishedRefs(tx: Tx): Promise<{ factId: string; route: string }[]> {
  const r = await tx.query<{ spec: Spec }>(
    `SELECT v.spec FROM site s
       JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id
       JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
      WHERE s.tenant_id = app_tenant_id()`,
  )
  return r.rows.flatMap(({ spec }) =>
    [...(spec.pages ?? []), ...(spec.catalogPages ?? [])].flatMap((page) =>
      scanFactRefs(page.document).refs.map((ref) => ({ factId: ref.factId, route: page.route ?? '/' })),
    ),
  )
}

export async function readFactTracking(db: Db, session: AdminSession, locale = 'en'): Promise<FactTracking> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    if (!(await can(tx, 'fact.manage', 'read'))) throw new AppError('forbidden', 'insufficient permission to read fact ledger')

    const uses = new Map<string, Map<string, FactUse>>()
    const add = (factId: string, use: FactUse) => {
      const found = uses.get(factId) ?? new Map<string, FactUse>()
      uses.set(factId, found.set(`${use.kind}:${use.id}`, use))
    }
    for (const page of await pagesWithRefs(tx)) {
      for (const ref of scanFactRefs(page.draft_data).refs) add(ref.factId, { kind: 'page', id: page.id, label: page.route })
    }
    for (const ref of await publishedRefs(tx)) add(ref.factId, { kind: 'live', id: ref.route, label: ref.route })
    const rows = await tx.query<{ fact_id: string; kind: FactUse['kind']; id: string; label: string }>(
      `SELECT t.fact_id, 'price' AS kind, p.id, p.name_zh AS label
         FROM price_tier t JOIN product p ON p.tenant_id = t.tenant_id AND p.id = t.product_id
        WHERE t.tenant_id = app_tenant_id() AND t.fact_id IS NOT NULL
       UNION ALL
       -- 编译器把上架产品的已确认参数自动排进它的产品页（merchant-site-compile 的 USABLE_PRODUCT_FACT_SQL）
       SELECT f.id, 'product', p.id, p.name_zh
         FROM fact f JOIN product p ON p.tenant_id = f.tenant_id AND p.id = f.subject_id
        WHERE f.tenant_id = app_tenant_id() AND f.subject_type = 'PRODUCT' AND p.status = 'ACTIVE' AND f.confirmed_by IS NOT NULL
          AND ${usable('f')} AND NOT (f.attribute_key = 'public_price' AND p.price_display = 'INQUIRY')
       UNION ALL
       SELECT a.fact_id, 'article', c.id, c.title
         FROM content_article_fact a JOIN content_hub_article c ON c.tenant_id = a.tenant_id AND c.id = a.article_id
        WHERE a.tenant_id = app_tenant_id()
       UNION ALL
       SELECT (l.source_refs #>> '{unitPrice,factId}')::uuid, 'quote', q.id, coalesce(q.number, left(q.id::text, 8))
         FROM quote_line l JOIN quote q ON q.tenant_id = l.tenant_id AND q.id = l.quote_id
        WHERE l.tenant_id = app_tenant_id() AND l.source_refs #>> '{unitPrice,factId}' IS NOT NULL
          AND q.status IN ('DRAFT', 'SENT', 'VIEWED')
       UNION ALL
       SELECT a.fact_id, 'post', s.id, s.platform || ' · ' || c.title
         FROM content_article_fact a
         JOIN content_article_social_post s ON s.tenant_id = a.tenant_id AND s.article_id = a.article_id
         JOIN content_hub_article c ON c.tenant_id = a.tenant_id AND c.id = a.article_id
        WHERE a.tenant_id = app_tenant_id()
       UNION ALL
       SELECT u.fact_id, CASE u.consumer_type WHEN 'QUOTE' THEN 'quote' WHEN 'SOCIAL_POST' THEN 'post' ELSE 'reply' END, u.consumer_id,
              coalesce(q.number, s.topic, left(u.consumer_id::text, 8))
         FROM fact_usage u
         LEFT JOIN quote q ON q.tenant_id = u.tenant_id AND q.id = u.quote_id
         LEFT JOIN social_post s ON s.tenant_id = u.tenant_id AND s.id = u.social_post_id
        WHERE u.tenant_id = app_tenant_id() AND u.consumer_type IN ('QUOTE', 'SOCIAL_POST', 'REPLY')`,
    )
    for (const r of rows.rows) add(r.fact_id, { kind: r.kind, id: r.id, label: r.label })

    const facts = await tx.query<{
      id: string
      attribute_key: string
      subject: string | null
      value: unknown
      valid_until: string | null
      status: string
      days_left: number | null
      risk_level: string
      own_claim: boolean
    }>(
      `SELECT f.id, f.attribute_key, p.name_zh AS subject, f.value, to_char(f.valid_until, 'YYYY-MM-DD') AS valid_until, f.status,
              f.valid_until - (now() AT TIME ZONE 'UTC')::date AS days_left, f.risk_level, ${OWN_CLAIM_SHOWN_SQL} AS own_claim
         FROM fact f LEFT JOIN product p ON p.tenant_id = f.tenant_id AND f.subject_type = 'PRODUCT' AND p.id = f.subject_id
        WHERE f.tenant_id = app_tenant_id()
          AND (f.id = ANY($1::uuid[]) OR (f.status IN ('CONFIRMED', 'EXPIRED') AND f.valid_until <= (now() AT TIME ZONE 'UTC')::date + 30))
        ORDER BY f.valid_until NULLS LAST, f.attribute_key, f.id`,
      [[...uses.keys()]],
    )
    const next = await replacements(tx, [...uses.keys()], locale)

    const expiring: FactTracking['expiring'][number][] = []
    const used: FactTracking['used'][number][] = []
    for (const f of facts.rows) {
      const base = { factId: f.id, attributeKey: f.attribute_key, subject: f.subject, value: displayFactValue(f.value, locale), validUntil: f.valid_until }
      const expired = f.status === 'EXPIRED' || (f.status === 'CONFIRMED' && f.days_left !== null && f.days_left <= 0)
      const list = [...(uses.get(f.id)?.values() ?? [])]
      if ((f.status === 'CONFIRMED' || f.status === 'EXPIRED') && f.days_left !== null && f.days_left <= 30) {
        const liveRoutes = list.filter((u) => u.kind === 'live').map((u) => u.label)
        expiring.push({ ...base, daysLeft: expired ? Math.min(f.days_left, 0) : f.days_left, useCount: list.length, liveRoutes })
      }
      if (list.length === 0) continue
      const state = expired ? 'expired' : f.status === 'CONFIRMED' ? 'current' : f.status === 'SUPERSEDED' ? 'replaced' : 'unusable'
      const notShown = !f.own_claim && classifyHighRiskCategory({ attributeKey: f.attribute_key, riskLevel: f.risk_level }) === 'certification'
      used.push({ ...base, state, replacement: next.get(f.id) ?? null, uses: list, notShown })
    }
    // 要处理的排在前面
    used.sort((a, b) => Number(a.state === 'current') - Number(b.state === 'current'))
    return { expiring, used, canSync: await can(tx, 'page.edit', 'write') }
  })
}

/** 把引用了旧事实的页面草稿改指现用事实，各存一个新版本；线上站点要重新发布才更新。 */
export async function syncFactPages(db: Db, session: AdminSession, factId: string): Promise<{ pages: number }> {
  try {
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      if (!(await can(tx, 'fact.manage', 'read')) || !(await can(tx, 'page.edit', 'write'))) {
        throw new AppError('forbidden', 'insufficient permission to update pages')
      }
      const target = (await replacements(tx, [factId], 'en')).get(factId)
      if (!target) throw new AppError('conflict', 'no confirmed replacement for this fact')
      const old = factId.toLowerCase()
      let pages = 0
      for (const page of await pagesWithRefs(tx, true)) {
        if (!scanFactRefs(page.draft_data).refs.some((r) => r.factId === old)) continue
        const doc = JSON.parse(JSON.stringify(page.draft_data), (key, v) =>
          key === '$fact' && typeof v === 'string' && v.toLowerCase() === old ? target.factId : v,
        ) as PageRow['draft_data']
        const version = page.draft_version + 1
        await tx.query(`UPDATE page SET draft_data = $2::jsonb, draft_version = $3 WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
          page.id,
          JSON.stringify(doc),
          version,
        ])
        await insertVersion(tx, session, page.id, version, doc)
        pages += 1
      }
      return { pages }
    })
  } catch (error) {
    // C3-07：别人正在编辑该页面
    if ((error as { code?: string }).code === '55P03') throw new AppError('conflict', 'a page is being edited by someone else')
    throw error
  }
}
