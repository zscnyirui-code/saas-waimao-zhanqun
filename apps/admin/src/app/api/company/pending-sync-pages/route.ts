// B3-01: a read-only worklist for current merchant drafts, not a publication or rebind operation.
import { ERROR_CODES, scanFactRefs } from '@platform/core'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const keys = ['founded_year', 'employee_count', 'factory_area_sqm', 'production_lines', 'annual_capacity']
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const batchSize = 50
type PageRow = { pageId: string; siteId: string; route: string; draftVersion: number; ids: string[]; unindexed: unknown }

function failure(code: 'invalid_input' | 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

// The cursor advances over current drafts inspected, not just matches. An empty window may have a nextCursor.
export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const after = new URL(request.url).searchParams.get('after')
    if (after !== null && !uuid.test(after)) return failure('invalid_input')
    const db = await getDb()
    const result = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows: permitted } = await tx.query(
        "SELECT 1 WHERE app_member_can($1::uuid, 'fact.manage', 'read') AND app_member_can($1::uuid, 'page.edit', 'read')",
        [session.tenantId],
      )
      if (!permitted.length) return null
      // #182 records every B3 numeric reference in a version atomically. Earlier versions have no such index:
      // use their immutable documents and the same canonical parser instead of silently returning false negatives.
      const { rows } = await tx.query<PageRow>(
        `
        WITH batch AS (
          SELECT p.id, p.site_id, p.route, p.draft_version, v.id AS version_id
          FROM page p JOIN page_version v ON v.tenant_id=p.tenant_id AND v.page_id=p.id AND v.version=p.draft_version
          WHERE p.tenant_id=$1 AND ($2::uuid IS NULL OR p.id>$2::uuid) ORDER BY p.id LIMIT $3
        )
        SELECT b.id AS "pageId", b.site_id AS "siteId", b.route, b.draft_version AS "draftVersion", i.ids,
          CASE WHEN cardinality(i.ids)=0 AND v.data @? 'lax $.**."$fact"' THEN v.data END AS unindexed
        FROM batch b JOIN page_version v ON v.tenant_id=$1 AND v.id=b.version_id
        CROSS JOIN LATERAL (
          SELECT ARRAY(SELECT DISTINCT f.id FROM fact_usage u JOIN fact f ON f.tenant_id=u.tenant_id AND f.id=u.fact_id
            WHERE u.tenant_id=$1 AND u.page_version_id=v.id AND f.subject_type='COMPANY' AND f.subject_id IS NULL
              AND f.attribute_key=ANY($4::text[]) AND jsonb_typeof(f.value->'n')='number') AS ids
        ) i ORDER BY b.id`,
        [session.tenantId, after, batchSize + 1, keys],
      )
      const batch = rows.slice(0, batchSize).map(({ ids, unindexed, ...page }) => ({
        page,
        ids: ids.length ? ids : scanFactRefs(unindexed).refs.map((r) => r.factId),
      }))
      const refs = [...new Set(batch.flatMap((r) => r.ids))]
      const stale = new Set<string>()
      if (refs.length) {
        // Walk backwards from today's confirmed number. Checking only its immediate predecessor would lose pages
        // that remained unchanged through two replacements. UNION also terminates on a malformed cycle.
        const changed = await tx.query<{ id: string }>(
          `
          WITH RECURSIVE numbers(id, attribute_key, supersedes_id, status) AS (
            SELECT id, attribute_key, supersedes_id, status FROM fact
            WHERE tenant_id=$1 AND subject_type='COMPANY' AND subject_id IS NULL AND attribute_key=ANY($2::text[])
              AND status='CONFIRMED' AND jsonb_typeof(value->'n')='number' AND supersedes_id IS NOT NULL
            UNION
            SELECT f.id, f.attribute_key, f.supersedes_id, f.status FROM numbers n JOIN fact f ON f.id=n.supersedes_id
            WHERE f.tenant_id=$1 AND f.subject_type='COMPANY' AND f.subject_id IS NULL AND f.attribute_key=n.attribute_key
              AND f.status='SUPERSEDED' AND jsonb_typeof(f.value->'n')='number'
          ) SELECT id FROM numbers WHERE status='SUPERSEDED' AND id=ANY($3::uuid[])`,
          [session.tenantId, keys, refs],
        )
        for (const row of changed.rows) stale.add(row.id)
      }
      return {
        pages: batch.filter((r) => r.ids.some((id) => stale.has(id))).map((r) => r.page),
        nextCursor: rows.length > batchSize ? batch[batch.length - 1]?.page.pageId : null,
      }
    })
    return result === null ? failure('forbidden') : Response.json(result, { headers })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
